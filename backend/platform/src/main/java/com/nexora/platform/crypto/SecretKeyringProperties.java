package com.nexora.platform.crypto;

import com.nexora.platform.config.SecretString;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;

/**
 * The data-encryption keyring {@link SecretBox} seals with.
 *
 * <p>Bound beside {@code NexoraProperties.Secrets} on the same prefix rather than inside it, so the single-key
 * record every test fixture builds keeps its shape. The single {@code nexora.secrets.data-encryption-key} is still
 * required and always joins the ring as {@link SecretBox#LEGACY_KEY_ID}: it is the key every pre-keyring
 * ciphertext was sealed with.
 *
 * @param dataEncryptionKeys additional keys, each {@code {id, key}}; the key is base64 of 32 bytes. Empty is the
 *                           single-key deployment this replaced
 * @param activeKeyId        the key new ciphertexts are sealed with; blank means {@code legacy}
 */
@ConfigurationProperties(prefix = "nexora.secrets")
public record SecretKeyringProperties(List<Key> dataEncryptionKeys, String activeKeyId) {

    public SecretKeyringProperties {
        dataEncryptionKeys = dataEncryptionKeys == null ? List.of() : List.copyOf(dataEncryptionKeys);
        activeKeyId = activeKeyId == null || activeKeyId.isBlank() ? SecretBox.LEGACY_KEY_ID : activeKeyId.strip();
    }

    /** One entry. {@code toString} never prints the key. */
    public record Key(String id, SecretString key) {
    }
}
