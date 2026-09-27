package com.nexora.platform.config;

import java.util.List;

/**
 * Contributes overridable settings to the runtime configuration catalogue.
 *
 * <p>Each module that owns a tunable declares its own keys, with the default taken from wherever the value lives
 * today — a {@code NexoraProperties} field, a {@code RateLimitPolicy} baseline, a module constant. That keeps the
 * default and its bound next to the code that consumes them, instead of a central list that silently drifts from
 * the constant it was copied from.
 *
 * <p>Keys must be unique across contributors; the catalogue refuses to start with a duplicate, because two modules
 * claiming one key would each believe they own the override.
 */
public interface RuntimeSettingContributor {

    List<RuntimeSettingDefinition> runtimeSettings();
}
