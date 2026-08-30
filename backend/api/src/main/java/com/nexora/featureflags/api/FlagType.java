package com.nexora.featureflags.api;

import java.util.Locale;
import java.util.Optional;

/**
 * What a flag is <em>for</em>, which determines how it is allowed to be operated and when it must die.
 *
 * <h2>Why the type is not cosmetic</h2>
 * Brief §54 says feature flags must not become permanent technical debt, and the usual failure is that
 * every flag is treated identically — so a rollout flag that finished eighteen months ago is still in the
 * code, still evaluated on every request, and nobody can tell whether removing it is safe. Recording the
 * intent at creation makes that answerable:
 *
 * <ul>
 *   <li>a {@link #RELEASE} flag is temporary by definition and is reported once it is fully rolled out;</li>
 *   <li>a {@link #KILL_SWITCH} is permanent by definition, so it must never appear in a stale-flag report
 *       and must be exercised on a schedule — an untested kill switch is not a control, it is a hope;</li>
 *   <li>an {@link #EXPERIMENT} has a readout and therefore an end date;</li>
 *   <li>a {@link #PERMISSION} flag is really an entitlement wearing a flag's clothes, and is called out
 *       so it can be migrated to a real permission rather than accumulating.</li>
 * </ul>
 *
 * <p>Matches the {@code featureflags_flag_type_valid} check constraint in {@code V1010}.
 */
public enum FlagType {

    /**
     * A temporary rollout. Expected to reach 100% and then be deleted.
     *
     * <p>{@code featureflags_flag_stale_idx} indexes exactly these once {@code fully_rolled_out_at} is
     * set, so the weekly stale-flag report is an index scan rather than a table scan.
     */
    RELEASE,

    /**
     * A permanent switch that degrades one subsystem without taking the product down.
     *
     * <p>The eight seeded in {@code V1011} are the operational vocabulary of brief §50: turning off
     * {@code search.enabled} returns a friendly empty state while feed and messaging keep working. Never
     * reported as stale, because it is supposed to outlive every release.
     */
    KILL_SWITCH,

    /** An A/B test. Has a readout, and therefore an end. */
    EXPERIMENT,

    /**
     * An entitlement expressed as a flag.
     *
     * <p>Tracked separately because it is usually a mistake: an entitlement belongs in
     * {@code RolePermissions}, where {@code EndpointAuthorizationCoverage} can see it, rather than in a
     * table a flag write can change. Naming the type is how the migration stays visible.
     */
    PERMISSION;

    /** Whether a stale-flag report should ever mention this type. */
    public boolean canBecomeStale() {
        return this == RELEASE || this == EXPERIMENT;
    }

    /**
     * Whether turning this off is an operational action rather than a product change.
     *
     * <p>Drives which permission is required: {@code flags:killswitch:write} rather than
     * {@code flags:write}, because pulling a kill switch during an incident and changing a rollout
     * percentage are different acts with different urgency and different reviewers.
     */
    public boolean isOperational() {
        return this == KILL_SWITCH;
    }

    /** Lenient parse for a value read from the database or a request body. */
    public static Optional<FlagType> parse(String value) {
        if (value == null || value.isBlank()) {
            return Optional.empty();
        }
        try {
            return Optional.of(valueOf(value.trim().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }
}
