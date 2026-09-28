package com.nexora.platform.crypto;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.config.SecretString;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Authenticated symmetric encryption for the few secrets that must be <em>recoverable</em>.
 *
 * <p>Almost nothing qualifies. Passwords are hashed, not encrypted. One-time tokens are hashed. The one
 * current use is the TOTP seed: verifying a code requires the original seed, so it cannot be hashed, and
 * storing it in the clear would turn a database read into a permanent MFA bypass for every enrolled
 * account.
 *
 * <h2>AES-256-GCM, and why authenticated mode is not optional</h2>
 * GCM gives confidentiality <b>and</b> integrity. With an unauthenticated mode such as CBC, an attacker
 * with write access could flip bits in a stored TOTP seed and observe the effect — and CBC padding
 * behaviour has a long history of being an oracle. GCM's tag makes tampering a decryption failure.
 *
 * <p>A fresh 12-byte nonce is generated per encryption and stored alongside the ciphertext. Reusing a
 * nonce under the same key is catastrophic for GCM (it leaks the authentication subkey), which is why
 * the nonce is never derived from anything and never cached.
 *
 * <h2>Wire formats and the keyring</h2>
 * <ul>
 *   <li>Version 1, {@code [1][nonce:12][ciphertext+tag]}: sealed before keys had ids. Always opened with the
 *       {@value #LEGACY_KEY_ID} key, which is {@code nexora.secrets.data-encryption-key}.</li>
 *   <li>Version 2, {@code [2][idLength:1][keyId][nonce:12][ciphertext+tag]}: names the key. The header is
 *       bound as GCM associated data, so rewriting the key id is a tag failure rather than a way to steer
 *       decryption to a different key.</li>
 * </ul>
 * New values are sealed with {@code nexora.secrets.active-key-id}. While that is still {@value #LEGACY_KEY_ID}
 * they are written as version 1, so an instance on the previous release can still open everything during a
 * rolling deploy; the first non-legacy active key switches writes to version 2. A ciphertext naming a key that is
 * not configured fails closed with an error that says which id is missing. Rotation is re-sealing every stored
 * value with the active key — {@link SecretReencryptionWorker} — and the runbook is RB-31 in
 * {@code docs/operations/RUNBOOKS.md}.
 */
@Component
@EnableConfigurationProperties(SecretKeyringProperties.class)
public class SecretBox {

    /** The id the single pre-keyring key is known by. */
    public static final String LEGACY_KEY_ID = "legacy";

    private static final byte VERSION_LEGACY = 1;
    private static final byte VERSION_KEYED = 2;
    private static final int NONCE_LENGTH = 12;
    private static final int TAG_BITS = 128;
    private static final int MAX_KEY_ID_LENGTH = 32;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final Map<String, SecretKey> keys;
    private final String activeKeyId;

    @Autowired
    public SecretBox(NexoraProperties properties, SecretKeyringProperties keyring) {
        this(ring(properties.secrets().dataEncryptionKey(), keyring), keyring.activeKeyId());
    }

    /** Visible for tests: raw 32-byte keys by id. */
    SecretBox(Map<String, byte[]> rawKeys, String activeKeyId) {
        Map<String, SecretKey> built = new LinkedHashMap<>();
        rawKeys.forEach((id, raw) -> {
            if (!isValidKeyId(id)) {
                throw new IllegalStateException("Data-encryption key id '" + id
                        + "' is invalid: use 1-32 characters from [A-Za-z0-9._-].");
            }
            if (raw.length != 32) {
                throw new IllegalStateException("Data-encryption key '" + id + "' must decode to exactly 32 bytes"
                        + " for AES-256; got " + raw.length + ". Generate one with: openssl rand -base64 32");
            }
            built.put(id, new SecretKeySpec(raw, "AES"));
        });
        if (!built.containsKey(activeKeyId)) {
            throw new IllegalStateException("nexora.secrets.active-key-id is '" + activeKeyId
                    + "', which is not a configured key. Configured: " + built.keySet());
        }
        this.keys = Map.copyOf(built);
        this.activeKeyId = activeKeyId;
    }

    /** Seals with the active key. */
    public byte[] encrypt(byte[] plaintext) {
        try {
            byte[] nonce = new byte[NONCE_LENGTH];
            RANDOM.nextBytes(nonce);
            byte[] header = header(activeKeyId);

            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, keys.get(activeKeyId), new GCMParameterSpec(TAG_BITS, nonce));
            if (header.length > 1) {
                cipher.updateAAD(header);
            }
            byte[] sealed = cipher.doFinal(plaintext);

            return ByteBuffer.allocate(header.length + NONCE_LENGTH + sealed.length)
                    .put(header)
                    .put(nonce)
                    .put(sealed)
                    .array();
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException("Encryption failed", e);
        }
    }

    public byte[] decrypt(byte[] envelope) {
        Parsed parsed = parse(envelope);
        SecretKey key = keys.get(parsed.keyId());
        if (key == null) {
            // Fails closed, and says exactly what is missing: the fix is configuration, never a fallback key.
            throw new UnknownKeyException(parsed.keyId());
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, parsed.nonce()));
            if (parsed.aad() != null) {
                cipher.updateAAD(parsed.aad());
            }
            return cipher.doFinal(parsed.sealed());
        } catch (java.security.GeneralSecurityException e) {
            // Includes tag mismatch, i.e. tampering or the wrong key. Deliberately not
            // distinguished: the caller cannot act differently and the difference is a useful hint
            // to an attacker.
            throw new IllegalStateException("Decryption failed", e);
        }
    }

    /** The id of the key that sealed this envelope, read from the header without decrypting. */
    public String keyIdOf(byte[] envelope) {
        return parse(envelope).keyId();
    }

    /** Whether the envelope is already sealed with the active key, i.e. needs no re-encryption. */
    public boolean isSealedWithActiveKey(byte[] envelope) {
        return activeKeyId.equals(keyIdOf(envelope));
    }

    /** Opens with whichever key sealed it and seals again with the active one. */
    public byte[] reseal(byte[] envelope) {
        byte[] plaintext = decrypt(envelope);
        try {
            return encrypt(plaintext);
        } finally {
            Arrays.fill(plaintext, (byte) 0);
        }
    }

    public String activeKeyId() {
        return activeKeyId;
    }

    /** Thrown when a ciphertext names a key id that is not configured. */
    public static final class UnknownKeyException extends IllegalStateException {

        private final String keyId;

        UnknownKeyException(String keyId) {
            super("Ciphertext is sealed with data-encryption key '" + keyId + "', which is not configured in "
                    + "nexora.secrets.data-encryption-keys. Restore that key; do not re-enrol users.");
            this.keyId = keyId;
        }

        public String keyId() {
            return keyId;
        }
    }

    // ------------------------------------------------------------------ internals

    private record Parsed(String keyId, byte[] aad, byte[] nonce, byte[] sealed) {
    }

    /** 1-32 characters from {@code [A-Za-z0-9._-]}; checked by hand rather than by regex (THREAT_MODEL.md T-20). */
    private static boolean isValidKeyId(String id) {
        if (id == null || id.isEmpty() || id.length() > MAX_KEY_ID_LENGTH) {
            return false;
        }
        for (int i = 0; i < id.length(); i++) {
            char c = id.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                    || c == '.' || c == '_' || c == '-';
            if (!ok) {
                return false;
            }
        }
        return true;
    }

    private static byte[] header(String keyId) {
        if (LEGACY_KEY_ID.equals(keyId)) {
            return new byte[]{VERSION_LEGACY};
        }
        byte[] id = keyId.getBytes(StandardCharsets.US_ASCII);
        return ByteBuffer.allocate(2 + id.length).put(VERSION_KEYED).put((byte) id.length).put(id).array();
    }

    private static Parsed parse(byte[] envelope) {
        if (envelope == null || envelope.length <= 1 + NONCE_LENGTH) {
            throw new IllegalArgumentException("Malformed ciphertext envelope");
        }
        byte version = envelope[0];
        int offset;
        String keyId;
        byte[] aad;
        if (version == VERSION_LEGACY) {
            offset = 1;
            keyId = LEGACY_KEY_ID;
            aad = null;
        } else if (version == VERSION_KEYED) {
            int idLength = envelope[1] & 0xFF;
            offset = 2 + idLength;
            if (idLength == 0 || envelope.length <= offset + NONCE_LENGTH) {
                throw new IllegalArgumentException("Malformed ciphertext envelope");
            }
            keyId = new String(envelope, 2, idLength, StandardCharsets.US_ASCII);
            aad = Arrays.copyOfRange(envelope, 0, offset);
        } else {
            throw new IllegalStateException("Unsupported ciphertext version " + version);
        }
        byte[] nonce = Arrays.copyOfRange(envelope, offset, offset + NONCE_LENGTH);
        byte[] sealed = Arrays.copyOfRange(envelope, offset + NONCE_LENGTH, envelope.length);
        return new Parsed(keyId, aad, nonce, sealed);
    }

    private static Map<String, byte[]> ring(SecretString legacy, SecretKeyringProperties keyring) {
        Map<String, byte[]> raw = new LinkedHashMap<>();
        for (SecretKeyringProperties.Key key : keyring.dataEncryptionKeys()) {
            if (key.id() == null || key.key() == null) {
                throw new IllegalStateException("Every nexora.secrets.data-encryption-keys entry needs an id and a key.");
            }
            if (raw.put(key.id(), decodeKey(key.key().reveal(), key.id())) != null) {
                throw new IllegalStateException("Data-encryption key id '" + key.id() + "' is configured twice.");
            }
        }
        // The single key is the legacy key unless the ring names a `legacy` entry itself, which then wins.
        if (!raw.containsKey(LEGACY_KEY_ID)) {
            raw.put(LEGACY_KEY_ID, decodeKey(legacy == null ? null : legacy.reveal(), LEGACY_KEY_ID));
        }
        return raw;
    }

    /**
     * Accepts either base64 or a raw 32-byte passphrase.
     *
     * <p>The passphrase path exists so a local {@code .env} does not need base64 gymnastics.
     * {@link com.nexora.platform.config.StartupSafetyValidator} rejects placeholder values in
     * production, so the convenience cannot be promoted by accident.
     */
    private static byte[] decodeKey(String configured, String id) {
        if (configured == null || configured.isBlank()) {
            throw new IllegalStateException(LEGACY_KEY_ID.equals(id)
                    ? "nexora.secrets.data-encryption-key is not set."
                    : "Data-encryption key '" + id + "' is empty.");
        }
        try {
            return Base64.getDecoder().decode(configured.trim());
        } catch (IllegalArgumentException notBase64) {
            return configured.trim().getBytes(StandardCharsets.UTF_8);
        }
    }
}
