package com.nexora.featureflags.api;

/**
 * A flag that has outlived its purpose.
 *
 * <p>Brief §54: a feature flag must not become permanent technical debt. A {@code RELEASE} or
 * {@code EXPERIMENT} flag that reached 100% and stayed there is a branch nobody is choosing between any more —
 * it is dead code with a runtime cost and a configuration surface. Kill switches are deliberately excluded,
 * because a kill switch at 100% is doing exactly its job.
 *
 * <h2>Why this lives in {@code api} rather than nested in {@code FlagStore}</h2>
 * It was a nested record on the store, which made {@code FeatureFlagController} depend on
 * {@code featureflags.infrastructure} to name its own return type — the violation
 * {@code LayerArchTest.webDoesNotReachInfrastructure} exists to catch. The rule matters here for an ordinary
 * reason: a response shape that belongs to a store cannot be changed without thinking about HTTP, and cannot
 * be changed for HTTP reasons without touching SQL.
 *
 * @param fullyRolledOutAt ISO-8601 instant at which the flag reached 100%, as a string. Kept as a string
 *                         because it is displayed rather than computed with, and a client that wants to
 *                         compare it can parse it
 */
public record StaleFlag(String key, String description, String fullyRolledOutAt) {
}
