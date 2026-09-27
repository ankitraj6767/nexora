package com.nexora.platform.config;

import java.time.Duration;
import java.util.Optional;

/**
 * Read port for runtime configuration overrides.
 *
 * <p>Implemented by the {@code featureflags} module over {@code featureflags_config}, with a local snapshot that is
 * invalidated through Redis and reloaded from PostgreSQL when Redis is unavailable. Consumers read through
 * {@link EffectiveLimits} or the typed helpers below, never the table.
 *
 * <h2>Reads never fail</h2>
 * Every method answers from memory. An implementation that could not load the store answers with no overrides, so
 * the effective value is the code/YAML default — the platform behaves exactly as it did before overrides existed.
 * That is the right failure direction: an override store outage must not change a limit, in either direction.
 *
 * <h2>Validation at read time</h2>
 * {@link #intValue} and {@link #durationValue} re-check each stored value against its definition's bounds, so a
 * value written under wider bounds by an earlier release is ignored rather than honoured once the code narrows them.
 */
public interface RuntimeSettings {

    /** The raw override for a key, if one is stored. Not bound-checked; prefer the typed readers. */
    Optional<String> override(String key);

    /**
     * A monotonically increasing number that changes whenever any override changes. Lets a consumer cache a
     * derived object (see {@link EffectiveLimits}) and rebuild it only when something actually moved.
     */
    long version();

    /** The definition for a key, if the key is known. */
    Optional<RuntimeSettingDefinition> definition(String key);

    default long intValue(String key, long fallback) {
        Optional<String> raw = override(key);
        if (raw.isEmpty()) {
            return fallback;
        }
        return definition(key)
                .flatMap(definition -> definition.canonicalise(raw.get()))
                .map(Long::parseLong)
                .orElse(fallback);
    }

    default Duration durationValue(String key, Duration fallback) {
        Optional<String> raw = override(key);
        if (raw.isEmpty()) {
            return fallback;
        }
        return definition(key)
                .flatMap(definition -> definition.canonicalise(raw.get()))
                .map(Duration::parse)
                .orElse(fallback);
    }

    /** The answer when no implementation is present: no overrides, ever. */
    RuntimeSettings NONE = new RuntimeSettings() {
        @Override
        public Optional<String> override(String key) {
            return Optional.empty();
        }

        @Override
        public long version() {
            return 0;
        }

        @Override
        public Optional<RuntimeSettingDefinition> definition(String key) {
            return Optional.empty();
        }
    };
}
