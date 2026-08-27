package com.nexora.platform.config;

import java.nio.CharBuffer;
import java.util.Arrays;
import java.util.Objects;

/**
 * A configuration value that must never appear in a log, a stack trace, an actuator response, or a
 * debugger-friendly {@code toString()}.
 *
 * <p>The problem this solves is mundane and extremely common: someone logs a configuration object,
 * or an exception message interpolates a properties record, and a signing key ends up in CloudWatch
 * with 90-day retention. Making the type refuse to print itself removes the whole class.
 *
 * <p>Backed by {@code char[]} rather than {@code String} so the value can be zeroed after use where
 * the lifecycle allows it. That is a modest benefit — the JVM may still have copies — and it is not
 * presented as more than it is.
 *
 * <p>Also enforces the production placeholder check: a value still holding {@code CHANGE_ME} or
 * ending in {@code _local_only} is rejected outright by {@link StartupSafetyValidator}, which is why
 * {@code .env.example} uses exactly those markers.
 */
public final class SecretString implements CharSequence {

    private static final String PLACEHOLDER_PREFIX = "CHANGE_ME";
    private static final String LOCAL_ONLY_SUFFIX = "_local_only";

    private final char[] value;

    private SecretString(char[] value) {
        this.value = value;
    }

    public static SecretString of(String value) {
        Objects.requireNonNull(value, "secret value must not be null");
        return new SecretString(value.toCharArray());
    }

    /** Empty rather than null, so a call site never has to null-check an optional secret. */
    public static SecretString empty() {
        return new SecretString(new char[0]);
    }

    /**
     * Reveals the value. Every call site should be reviewable — pass the {@code SecretString} down as
     * far as possible and reveal it only where the underlying API demands a {@code String}.
     */
    public String reveal() {
        return new String(value);
    }

    public char[] revealChars() {
        return value.clone();
    }

    public boolean isEmpty() {
        return value.length == 0;
    }

    /** True when this is still an unreplaced placeholder from {@code .env.example}. */
    public boolean isPlaceholder() {
        String raw = new String(value);
        return raw.startsWith(PLACEHOLDER_PREFIX) || raw.endsWith(LOCAL_ONLY_SUFFIX);
    }

    /** Zeroes the backing array. Best effort — the JVM may hold copies. */
    public void clear() {
        Arrays.fill(value, '\0');
    }

    // ------------------------------------------------------------------ CharSequence

    @Override
    public int length() {
        return value.length;
    }

    @Override
    public char charAt(int index) {
        return value[index];
    }

    @Override
    public CharSequence subSequence(int start, int end) {
        return CharBuffer.wrap(value, start, end - start);
    }

    // ------------------------------------------------------------------ safety

    /** Always {@code "***"}. This is the entire point of the type. */
    @Override
    public String toString() {
        return "***";
    }

    /** Constant-time comparison, so equality checks are not a timing oracle. */
    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof SecretString secret)) {
            return false;
        }
        return java.security.MessageDigest.isEqual(
                new String(value).getBytes(java.nio.charset.StandardCharsets.UTF_8),
                new String(secret.value).getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    /**
     * Deliberately constant.
     *
     * <p>A real hash would let a value be identified by hashing candidates, and a secret has no
     * legitimate use as a map key. The cost is that a {@code Set<SecretString>} degenerates to a list,
     * which is fine because nobody should be building one.
     */
    @Override
    public int hashCode() {
        return 0;
    }
}
