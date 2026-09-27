package com.nexora.platform.outbound;

import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.PrivateKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Base64;

/** Reads a PKCS#8 private key from PEM text, or from base64 of that text (how env vars usually carry it). */
public final class PemKeys {

    private PemKeys() {
    }

    public static String unwrap(String raw) {
        String value = raw.strip();
        if (value.startsWith("-----") || value.startsWith("{")) {
            return value;
        }
        try {
            return new String(Base64.getDecoder().decode(value), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            return value;
        }
    }

    public static PrivateKey pkcs8(String pem, String algorithm) {
        String body = unwrap(pem)
                .replace("\\n", "\n")
                .replaceAll("-----BEGIN [A-Z ]+-----", "")
                .replaceAll("-----END [A-Z ]+-----", "")
                .replaceAll("\\s", "");
        try {
            return KeyFactory.getInstance(algorithm)
                    .generatePrivate(new PKCS8EncodedKeySpec(Base64.getDecoder().decode(body)));
        } catch (Exception e) {
            throw new IllegalStateException("The configured " + algorithm + " private key could not be read", e);
        }
    }
}
