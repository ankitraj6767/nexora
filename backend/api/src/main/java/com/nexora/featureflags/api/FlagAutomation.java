package com.nexora.featureflags.api;

import java.util.Map;
import java.util.Optional;

/**
 * The one flag write another module may make: an automated guardrail turning a flag <b>off</b>.
 *
 * <h2>Why a separate port from {@link FeatureFlags}</h2>
 * {@link FeatureFlags} is read-only and never throws, and every module depends on that. A write belongs on a
 * narrower interface that only a module running a guardrail needs, and it is deliberately one-directional: there is
 * no {@code enable}. An automated system that could turn features on would be a launch mechanism nobody decided on;
 * one that can only turn them off is a circuit breaker, and the worst it can do is take an experiment down early.
 *
 * <h2>Audited as the system actor</h2>
 * The change is written through {@code platform.security.audit.AuditRecorder} in the caller's transaction, with the
 * reserved system actor id ({@link #SYSTEM_ACTOR_ID}), the rule name in the reason, and the evidence in the after
 * state — so "who turned this off" has a truthful answer ({@code MODERATION_SYSTEM.md} §12: automated actions are
 * recorded with the rule that took them). If the audit row cannot be written, the flag does not change.
 */
public interface FlagAutomation {

    /**
     * The reserved actor id for automated changes. The nil UUID: never produced by {@code Uuid7} (which sets version
     * bits), so it cannot collide with an account.
     */
    String SYSTEM_ACTOR_ID = "00000000-0000-0000-0000-000000000000";

    /** A flag's master switch and percentage, uncached. Empty when no such flag exists or it cannot be read. */
    Optional<FlagState> state(String flagKey);

    /**
     * Turns a flag's master switch off, keeping its rollout percentage so an operator can restore it with one change.
     *
     * <p>Must run inside a transaction ({@code MANDATORY}); the flag write and its audit row commit with the caller's
     * other writes. The definition cache is invalidated before and again after commit.
     *
     * @param rule     stable name of the rule that fired, e.g. {@code feed.personalisation.guardrail}
     * @param evidence ids-and-numbers only; recorded in the audit row's after state
     * @return true when this call turned the flag off; false when it was already off or does not exist
     */
    boolean disableAutomatically(String flagKey, String rule, String reason, Map<String, Object> evidence);

    /** @param enabled the master switch; {@code rolloutPercent} applies only while it is on */
    record FlagState(String key, String type, boolean enabled, int rolloutPercent) {
    }
}
