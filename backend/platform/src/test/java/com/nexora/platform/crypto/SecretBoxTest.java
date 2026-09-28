package com.nexora.platform.crypto;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.LinkedHashMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("SecretBox keyring")
class SecretBoxTest {

    private static final byte[] LEGACY = key(1);
    private static final byte[] NEXT = key(2);
    private static final byte[] SEED = "totp-seed-20-bytes!!".getBytes(StandardCharsets.UTF_8);

    @Test
    @DisplayName("a pre-keyring (version 1) ciphertext still opens with the legacy key")
    void legacyCiphertextStillOpens() throws Exception {
        byte[] preKeyring = sealAsVersionOne(LEGACY, SEED);

        SecretBox rotated = box(Map.of(SecretBox.LEGACY_KEY_ID, LEGACY, "2026q3", NEXT), "2026q3");

        assertThat(rotated.keyIdOf(preKeyring)).isEqualTo(SecretBox.LEGACY_KEY_ID);
        assertThat(rotated.decrypt(preKeyring)).isEqualTo(SEED);
    }

    @Test
    @DisplayName("new ciphertexts carry the active key id, and open")
    void newCiphertextUsesTheActiveKey() {
        SecretBox box = box(Map.of(SecretBox.LEGACY_KEY_ID, LEGACY, "2026q3", NEXT), "2026q3");

        byte[] sealed = box.encrypt(SEED);

        assertThat(sealed[0]).isEqualTo((byte) 2);
        assertThat(box.keyIdOf(sealed)).isEqualTo("2026q3");
        assertThat(box.isSealedWithActiveKey(sealed)).isTrue();
        assertThat(box.decrypt(sealed)).isEqualTo(SEED);
    }

    @Test
    @DisplayName("while the active key is legacy, writes stay version 1 so the previous release can read them")
    void legacyActiveKeepsVersionOne() throws Exception {
        SecretBox box = box(Map.of(SecretBox.LEGACY_KEY_ID, LEGACY), SecretBox.LEGACY_KEY_ID);

        byte[] sealed = box.encrypt(SEED);

        assertThat(sealed[0]).isEqualTo((byte) 1);
        assertThat(openAsVersionOne(LEGACY, sealed)).isEqualTo(SEED);
    }

    @Test
    @DisplayName("an unknown key id fails closed and names the missing key")
    void unknownKeyFailsClosed() {
        byte[] sealedElsewhere = box(Map.of(SecretBox.LEGACY_KEY_ID, LEGACY, "retired", NEXT), "retired")
                .encrypt(SEED);
        SecretBox withoutIt = box(Map.of(SecretBox.LEGACY_KEY_ID, LEGACY), SecretBox.LEGACY_KEY_ID);

        assertThatThrownBy(() -> withoutIt.decrypt(sealedElsewhere))
                .isInstanceOfSatisfying(SecretBox.UnknownKeyException.class,
                        e -> assertThat(e.keyId()).isEqualTo("retired"))
                .hasMessageContaining("'retired'")
                .hasMessageContaining("not configured");
    }

    @Test
    @DisplayName("rewriting the key id in the header is a tag failure, not a way to pick another key")
    void keyIdIsAuthenticated() {
        Map<String, byte[]> keys = Map.of(SecretBox.LEGACY_KEY_ID, LEGACY, "aaaa", NEXT, "bbbb", NEXT);
        SecretBox box = box(keys, "aaaa");
        byte[] sealed = box.encrypt(SEED);
        // Same key material under a different id: only the associated data differs.
        byte[] relabelled = sealed.clone();
        byte[] other = "bbbb".getBytes(StandardCharsets.US_ASCII);
        System.arraycopy(other, 0, relabelled, 2, other.length);

        assertThatThrownBy(() -> box.decrypt(relabelled))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("Decryption failed");
    }

    @Test
    @DisplayName("reseal moves a legacy ciphertext onto the active key")
    void resealMovesToTheActiveKey() throws Exception {
        SecretBox box = box(Map.of(SecretBox.LEGACY_KEY_ID, LEGACY, "2026q3", NEXT), "2026q3");
        byte[] legacy = sealAsVersionOne(LEGACY, SEED);

        byte[] resealed = box.reseal(legacy);

        assertThat(box.keyIdOf(resealed)).isEqualTo("2026q3");
        assertThat(box.decrypt(resealed)).isEqualTo(SEED);
    }

    @Test
    @DisplayName("refuses an active id that is not configured, and a key of the wrong length")
    void refusesBadConfiguration() {
        assertThatThrownBy(() -> box(Map.of(SecretBox.LEGACY_KEY_ID, LEGACY), "nope"))
                .hasMessageContaining("active-key-id");
        assertThatThrownBy(() -> box(Map.of(SecretBox.LEGACY_KEY_ID, new byte[16]), SecretBox.LEGACY_KEY_ID))
                .hasMessageContaining("32 bytes");
        assertThatThrownBy(() -> box(Map.of(SecretBox.LEGACY_KEY_ID, LEGACY, "bad id!", NEXT),
                SecretBox.LEGACY_KEY_ID))
                .hasMessageContaining("invalid");
    }

    // ------------------------------------------------------------------ helpers

    private static SecretBox box(Map<String, byte[]> keys, String active) {
        return new SecretBox(new LinkedHashMap<>(keys), active);
    }

    private static byte[] key(int seed) {
        byte[] key = new byte[32];
        java.util.Arrays.fill(key, (byte) seed);
        return key;
    }

    /** Exactly what SecretBox wrote before keys had ids. */
    private static byte[] sealAsVersionOne(byte[] key, byte[] plaintext) throws Exception {
        byte[] nonce = new byte[12];
        new SecureRandom().nextBytes(nonce);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        byte[] sealed = cipher.doFinal(plaintext);
        return ByteBuffer.allocate(1 + 12 + sealed.length).put((byte) 1).put(nonce).put(sealed).array();
    }

    private static byte[] openAsVersionOne(byte[] key, byte[] envelope) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"),
                new GCMParameterSpec(128, java.util.Arrays.copyOfRange(envelope, 1, 13)));
        return cipher.doFinal(java.util.Arrays.copyOfRange(envelope, 13, envelope.length));
    }
}
