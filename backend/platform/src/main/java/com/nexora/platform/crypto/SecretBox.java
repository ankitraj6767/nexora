package com.nexora.platform.crypto;

import com.nexora.platform.config.NexoraProperties;
import org.springframework.stereotype.Component;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.security.SecureRandom;
import java.util.Base64;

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
 * <h2>Wire format</h2>
 * {@code [version:1][nonce:12][ciphertext+tag:n]}. The version byte exists so that changing the
 * algorithm later is a decrypt-old / encrypt-new decision per row rather than a migration that must run
 * before anyone can sign in.
 */
@Component
public class SecretBox {

    private static final byte VERSION_AES_256_GCM = 1;
    private static final int NONCE_LENGTH = 12;
    private static final int TAG_BITS = 128;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final SecretKey key;

    public SecretBox(NexoraProperties properties) {
        byte[] raw = decodeKey(properties.secrets().dataEncryptionKey().reveal());
        if (raw.length != 32) {
            throw new IllegalStateException(
                    "nexora.secrets.data-encryption-key must decode to exactly 32 bytes for AES-256; got "
                            + raw.length + ". Generate one with: openssl rand -base64 32");
        }
        this.key = new SecretKeySpec(raw, "AES");
    }

    public byte[] encrypt(byte[] plaintext) {
        try {
            byte[] nonce = new byte[NONCE_LENGTH];
            RANDOM.nextBytes(nonce);

            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, nonce));
            byte[] sealed = cipher.doFinal(plaintext);

            return ByteBuffer.allocate(1 + NONCE_LENGTH + sealed.length)
                    .put(VERSION_AES_256_GCM)
                    .put(nonce)
                    .put(sealed)
                    .array();
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException("Encryption failed", e);
        }
    }

    public byte[] decrypt(byte[] envelope) {
        if (envelope == null || envelope.length <= 1 + NONCE_LENGTH) {
            throw new IllegalArgumentException("Malformed ciphertext envelope");
        }
        byte version = envelope[0];
        if (version != VERSION_AES_256_GCM) {
            throw new IllegalStateException("Unsupported ciphertext version " + version);
        }
        try {
            byte[] nonce = new byte[NONCE_LENGTH];
            System.arraycopy(envelope, 1, nonce, 0, NONCE_LENGTH);
            byte[] sealed = new byte[envelope.length - 1 - NONCE_LENGTH];
            System.arraycopy(envelope, 1 + NONCE_LENGTH, sealed, 0, sealed.length);

            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, nonce));
            return cipher.doFinal(sealed);
        } catch (java.security.GeneralSecurityException e) {
            // Includes tag mismatch, i.e. tampering or the wrong key. Deliberately not
            // distinguished: the caller cannot act differently and the difference is a useful hint
            // to an attacker.
            throw new IllegalStateException("Decryption failed", e);
        }
    }

    /**
     * Accepts either base64 or a raw 32-byte passphrase.
     *
     * <p>The passphrase path exists so a local {@code .env} does not need base64 gymnastics.
     * {@link com.nexora.platform.config.StartupSafetyValidator} rejects placeholder values in
     * production, so the convenience cannot be promoted by accident.
     */
    private static byte[] decodeKey(String configured) {
        if (configured == null || configured.isBlank()) {
            throw new IllegalStateException("nexora.secrets.data-encryption-key is not set.");
        }
        try {
            return Base64.getDecoder().decode(configured.trim());
        } catch (IllegalArgumentException notBase64) {
            return configured.trim().getBytes(java.nio.charset.StandardCharsets.UTF_8);
        }
    }
}
