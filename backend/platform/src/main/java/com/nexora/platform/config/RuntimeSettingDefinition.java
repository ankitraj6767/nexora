package com.nexora.platform.config;

import java.math.BigDecimal;
import java.time.Duration;
import java.util.Optional;

/**
 * One operational setting that may be overridden at runtime, with the bounds that make overriding it safe.
 *
 * <p>The bounds are <b>code</b>, not data, and that is the design. {@code featureflags_config} has
 * {@code min_value}/{@code max_value} columns, and if those were the authority then the same {@code config:write}
 * grant that changes a value could also widen its bounds — a limit whose ceiling is editable by the person
 * raising it has no ceiling. So the columns are written from here for the record and never read back as policy:
 * a write outside {@link #min()}..{@link #max()} is a {@code 400}, and a stored value that falls outside bounds
 * tightened by a later release is ignored at read time rather than honoured.
 *
 * @param key          dotted, kebab-case: {@code limits.post-body-max-chars}, {@code ratelimit.login.ip.capacity}
 * @param type         how the stored string is parsed
 * @param min          inclusive lower bound. For {@link Type#DURATION}, in seconds
 * @param max          inclusive upper bound. For {@link Type#DURATION}, in seconds
 * @param defaultValue the value in effect with no override, rendered in the same format a write uses
 * @param description  shown on the staff configuration screen
 * @param rateLimit    true for rate-limit budgets, which need {@code config:ratelimit:write} in addition to
 *                     {@code config:write}
 */
public record RuntimeSettingDefinition(String key,
                                       Type type,
                                       BigDecimal min,
                                       BigDecimal max,
                                       String defaultValue,
                                       String description,
                                       boolean rateLimit) {

    public enum Type {
        /** A whole number. */
        INTEGER,
        /** An ISO-8601 duration ({@code PT24H}). Bounds are in seconds. */
        DURATION
    }

    public static RuntimeSettingDefinition integer(String key, long min, long max, long defaultValue,
                                                   String description) {
        return new RuntimeSettingDefinition(key, Type.INTEGER, BigDecimal.valueOf(min), BigDecimal.valueOf(max),
                Long.toString(defaultValue), description, false);
    }

    public static RuntimeSettingDefinition duration(String key, Duration min, Duration max, Duration defaultValue,
                                                    String description) {
        return new RuntimeSettingDefinition(key, Type.DURATION, BigDecimal.valueOf(min.toSeconds()),
                BigDecimal.valueOf(max.toSeconds()), defaultValue.toString(), description, false);
    }

    public static RuntimeSettingDefinition rateLimit(String key, long min, long max, long defaultValue,
                                                     String description) {
        return new RuntimeSettingDefinition(key, Type.INTEGER, BigDecimal.valueOf(min), BigDecimal.valueOf(max),
                Long.toString(defaultValue), description, true);
    }

    /**
     * Parses and bound-checks a candidate value.
     *
     * @return the canonical string form when valid, empty when it does not parse or is out of bounds
     */
    public Optional<String> canonicalise(String raw) {
        if (raw == null || raw.isBlank()) {
            return Optional.empty();
        }
        String value = raw.strip();
        try {
            return switch (type) {
                case INTEGER -> {
                    long parsed = Long.parseLong(value);
                    yield within(BigDecimal.valueOf(parsed)) ? Optional.of(Long.toString(parsed)) : Optional.empty();
                }
                case DURATION -> {
                    Duration parsed = Duration.parse(value);
                    yield within(BigDecimal.valueOf(parsed.toSeconds()))
                            ? Optional.of(parsed.toString())
                            : Optional.empty();
                }
            };
        } catch (RuntimeException unparseable) {
            return Optional.empty();
        }
    }

    private boolean within(BigDecimal candidate) {
        return candidate.compareTo(min) >= 0 && candidate.compareTo(max) <= 0;
    }
}
