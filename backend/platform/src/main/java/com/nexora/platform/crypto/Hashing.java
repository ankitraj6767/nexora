package com.nexora.platform.crypto;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * The hashing and random-generation primitives used by credentials, one-time tokens and lookup hashes.
 *
 * <p>Centralised for one reason: every one of these operations has a way to get it subtly wrong that
 * still compiles and still passes a happy-path test. A token generated from {@code Math.random()}, a
 * comparison done with {@code equals} on a MAC, a "hash" that is really an encoding — all of them look
 * fine until someone is attacking them.
 *
 * <h2>What belongs here and what does not</h2>
 * Passwords are <b>not</b> hashed here. They go through Argon2id via the {@code PasswordEncoder} bean,
 * because a password hash needs to be slow and memory-hard and everything in this class is deliberately
 * fast. SHA-256 is correct for a 256-bit random token (there is nothing to brute-force) and completely
 * wrong for a human-chosen password.
 */
public final class Hashing {

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Base64.Encoder URL_ENCODER = Base64.getUrlEncoder().withoutPadding();

    private Hashing() {
    }

    /**
     * SHA-256 of a UTF-8 string.
     *
     * <p>Used to store one-time tokens (refresh, password reset, OTP codes). Only the digest is
     * persisted, so a database dump yields nothing usable: the token itself has 256 bits of entropy, so
     * the digest is not brute-forceable, and there is no need for a salt.
     */
    public static byte[] sha256(String value) {
        return sha256(value.getBytes(StandardCharsets.UTF_8));
    }

    public static byte[] sha256(byte[] value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value);
        } catch (NoSuchAlgorithmException e) {
            // SHA-256 is mandatory in every JVM. Reaching here means a broken runtime.
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    /**
     * HMAC-SHA-256.
     *
     * <p>Used for peppered lookup hashes ({@code identity_email.lookup_hash}) and for the deletion
     * pseudonym. A plain digest would be reversible by anyone with the table and a dictionary of email
     * addresses; keyed hashing makes that require the key as well
     * ({@code THREAT_MODEL.md} T-16).
     */
    public static byte[] hmacSha256(String key, String message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 unavailable", e);
        }
    }

    /**
     * Length-constant comparison.
     *
     * <p>Always used when comparing a client-supplied secret against a stored one. A short-circuiting
     * comparison leaks the position of the first differing byte through timing, which is enough to
     * recover a token one byte at a time given enough attempts.
     */
    public static boolean constantTimeEquals(byte[] a, byte[] b) {
        return a != null && b != null && MessageDigest.isEqual(a, b);
    }

    /**
     * A URL-safe random token.
     *
     * @param bytes entropy in bytes; 32 (256 bits) for anything that authenticates
     */
    public static String randomToken(int bytes) {
        if (bytes < 16) {
            throw new IllegalArgumentException(
                    "Refusing to generate a token with fewer than 128 bits of entropy.");
        }
        byte[] buffer = new byte[bytes];
        RANDOM.nextBytes(buffer);
        return URL_ENCODER.encodeToString(buffer);
    }

    /** The standard 256-bit token used for refresh tokens and reset links. */
    public static String randomToken() {
        return randomToken(32);
    }

    /**
     * A numeric one-time code.
     *
     * <p>Six digits is only ~20 bits, which is safe <em>only</em> because the challenge row enforces a
     * 5-attempt cap and a short expiry. The code length and the attempt cap are one control, not two —
     * raising the cap without lengthening the code breaks it.
     */
    public static String randomNumericCode(int digits) {
        if (digits < 4 || digits > 10) {
            throw new IllegalArgumentException("OTP length must be between 4 and 10 digits.");
        }
        StringBuilder code = new StringBuilder(digits);
        for (int i = 0; i < digits; i++) {
            code.append(RANDOM.nextInt(10));
        }
        return code.toString();
    }

    /** Random bytes, for TOTP secrets and recovery codes. */
    public static byte[] randomBytes(int length) {
        byte[] buffer = new byte[length];
        RANDOM.nextBytes(buffer);
        return buffer;
    }

    /**
     * A human-transcribable recovery code, e.g. {@code 7K4M-9PXQ-2WVR}.
     *
     * <p>Crockford-style alphabet with {@code I}, {@code L}, {@code O}, {@code U} and {@code 0}/{@code 1}
     * removed. These codes get written on paper and read back over a phone call; excluding the
     * characters people mistype is not cosmetic, it is the difference between a recovery code that works
     * and a support ticket.
     */
    public static String randomRecoveryCode() {
        final String alphabet = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
        StringBuilder code = new StringBuilder(14);
        for (int group = 0; group < 3; group++) {
            if (group > 0) {
                code.append('-');
            }
            for (int i = 0; i < 4; i++) {
                code.append(alphabet.charAt(RANDOM.nextInt(alphabet.length())));
            }
        }
        return code.toString();
    }

    /** Normalises a recovery code as typed: strips separators, upper-cases. */
    public static String normaliseRecoveryCode(String raw) {
        return raw == null
                ? null
                : raw.replaceAll("[^A-Za-z0-9]", "").toUpperCase(java.util.Locale.ROOT);
    }

    public static String toHex(byte[] value) {
        StringBuilder hex = new StringBuilder(value.length * 2);
        for (byte b : value) {
            hex.append(Character.forDigit((b >> 4) & 0xF, 16));
            hex.append(Character.forDigit(b & 0xF, 16));
        }
        return hex.toString();
    }
}
