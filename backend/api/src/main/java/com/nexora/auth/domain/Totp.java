package com.nexora.auth.domain;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.Locale;

/**
 * RFC 6238 time-based one-time passwords.
 *
 * <h2>Why HMAC-SHA-1</h2>
 * Not because SHA-1 is a good hash — it is not — but because every authenticator app in the world
 * implements RFC 6238's default, and HMAC-SHA-1's collision weakness is irrelevant to a 30-second
 * 6-digit code derived from a 160-bit shared secret. Choosing SHA-256 here would be cryptographic
 * theatre that breaks Google Authenticator.
 *
 * <h2>The verification window</h2>
 * One step either side of "now". That covers a phone whose clock is up to 30 seconds off and a user who
 * types slowly, and it costs a factor of three in the guess space — which is why the attempt cap on the
 * calling side is what actually holds the line, not the window width.
 *
 * <p>Verification is length-constant across the candidate steps: every step is computed and compared
 * with a constant-time equality before the result is returned, so timing does not reveal <em>which</em>
 * step matched or whether an early one did.
 */
public final class Totp {

    private static final String ALGORITHM = "HmacSHA1";
    private static final int SECRET_BYTES = 20;
    private static final int DEFAULT_DIGITS = 6;
    private static final int DEFAULT_PERIOD_SECONDS = 30;
    /** Steps checked either side of the current one. */
    private static final int DRIFT_STEPS = 1;

    private static final char[] BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".toCharArray();

    private Totp() {
    }

    /** A fresh 160-bit seed, the RFC 6238 recommended length. */
    public static byte[] generateSecret() {
        return com.nexora.platform.crypto.Hashing.randomBytes(SECRET_BYTES);
    }

    /**
     * Verifies a code against the seed.
     *
     * @return the matched time step, or {@code -1} when no step matched. The step is returned so the
     *         caller can persist it and refuse a replay of the same one
     */
    public static long verify(byte[] secret, String code, Instant now, int digits, int periodSeconds) {
        if (code == null) {
            return -1;
        }
        String candidate = code.replaceAll("\\s", "");
        if (candidate.length() != digits || !candidate.chars().allMatch(Character::isDigit)) {
            return -1;
        }

        long currentStep = now.getEpochSecond() / periodSeconds;
        long matched = -1;

        // Every step is evaluated, and the loop does not break early. Breaking on the first match
        // would make "matched at step-1" measurably faster than "matched at step+1".
        for (long offset = -DRIFT_STEPS; offset <= DRIFT_STEPS; offset++) {
            String expected = generate(secret, currentStep + offset, digits);
            if (constantTimeEquals(expected, candidate) && matched < 0) {
                matched = currentStep + offset;
            }
        }
        return matched;
    }

    public static long verify(byte[] secret, String code, Instant now) {
        return verify(secret, code, now, DEFAULT_DIGITS, DEFAULT_PERIOD_SECONDS);
    }

    /** Generates the code for a given time step. */
    public static String generate(byte[] secret, long timeStep, int digits) {
        byte[] counter = new byte[8];
        long value = timeStep;
        for (int i = 7; i >= 0; i--) {
            counter[i] = (byte) (value & 0xFF);
            value >>>= 8;
        }

        byte[] digest;
        try {
            Mac mac = Mac.getInstance(ALGORITHM);
            mac.init(new SecretKeySpec(secret, ALGORITHM));
            digest = mac.doFinal(counter);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA1 unavailable", e);
        }

        // RFC 4226 dynamic truncation.
        int offset = digest[digest.length - 1] & 0x0F;
        int binary = ((digest[offset] & 0x7F) << 24)
                | ((digest[offset + 1] & 0xFF) << 16)
                | ((digest[offset + 2] & 0xFF) << 8)
                | (digest[offset + 3] & 0xFF);

        int modulus = (int) Math.pow(10, digits);
        return String.format(Locale.ROOT, "%0" + digits + "d", binary % modulus);
    }

    /**
     * The {@code otpauth://} provisioning URI an authenticator app scans.
     *
     * <p>The label is {@code issuer:accountName} and {@code issuer} is repeated as a parameter, because
     * some apps read one and some read the other, and getting it wrong means the entry appears in the
     * user's app with no name on it.
     */
    public static String provisioningUri(byte[] secret, String issuer, String accountName) {
        String label = urlEncode(issuer) + ":" + urlEncode(accountName);
        return "otpauth://totp/%s?secret=%s&issuer=%s&algorithm=SHA1&digits=%d&period=%d"
                .formatted(label, base32Encode(secret), urlEncode(issuer),
                        DEFAULT_DIGITS, DEFAULT_PERIOD_SECONDS);
    }

    /**
     * Base32 without padding, as authenticator apps expect.
     *
     * <p>Hand-rolled because {@code java.util.Base64} is base64 and there is no base32 in the JDK.
     */
    public static String base32Encode(byte[] data) {
        StringBuilder encoded = new StringBuilder((data.length * 8 + 4) / 5);
        int buffer = 0;
        int bitsLeft = 0;
        for (byte b : data) {
            buffer = (buffer << 8) | (b & 0xFF);
            bitsLeft += 8;
            while (bitsLeft >= 5) {
                encoded.append(BASE32_ALPHABET[(buffer >> (bitsLeft - 5)) & 0x1F]);
                bitsLeft -= 5;
            }
        }
        if (bitsLeft > 0) {
            encoded.append(BASE32_ALPHABET[(buffer << (5 - bitsLeft)) & 0x1F]);
        }
        return encoded.toString();
    }

    private static boolean constantTimeEquals(String a, String b) {
        return java.security.MessageDigest.isEqual(
                a.getBytes(StandardCharsets.US_ASCII),
                b.getBytes(StandardCharsets.US_ASCII));
    }

    private static String urlEncode(String value) {
        return java.net.URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }
}
