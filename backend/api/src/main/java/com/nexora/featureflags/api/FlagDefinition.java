package com.nexora.featureflags.api;

import java.util.List;

/**
 * A flag and its targeting rules, as the evaluator sees it.
 *
 * <p>Immutable and detached from JPA on purpose. This is what gets cached, what the evaluator takes, and
 * what a unit test constructs — none of which should require an entity, a session, or a database.
 *
 * @param key            the flag key, e.g. {@code search.enabled}
 * @param type           what the flag is for; drives which permission may change it
 * @param enabled        the master switch. False means off for everybody, whatever the rules say
 * @param rolloutPercent 0–100, applied only after every rule has declined to decide
 * @param killSwitch     whether this is a kill switch, from the column rather than inferred from
 *                       {@code type} — see the note in {@link #isOperationalSwitch()}
 * @param rules          targeting rules in evaluation order; the caller supplies them already sorted
 */
public record FlagDefinition(
        String key,
        FlagType type,
        boolean enabled,
        int rolloutPercent,
        boolean killSwitch,
        List<TargetingRule> rules
) {

    public FlagDefinition {
        if (key == null || key.isBlank()) {
            throw new IllegalArgumentException("A flag needs a key");
        }
        if (rolloutPercent < 0 || rolloutPercent > 100) {
            // Also enforced by featureflags_flag_rollout_range. Checked here too because this record is
            // constructed by tests and by a cache read, neither of which goes through the constraint.
            throw new IllegalArgumentException(
                    "rolloutPercent must be 0..100, got " + rolloutPercent + " for " + key);
        }
        rules = rules == null ? List.of() : List.copyOf(rules);
    }

    /** A flag that is off for everybody. Used for an unknown key — see {@code FlagEvaluator}. */
    public static FlagDefinition disabled(String key) {
        return new FlagDefinition(key, FlagType.RELEASE, false, 0, false, List.of());
    }

    /**
     * Whether changing this requires {@code flags:killswitch:write} rather than {@code flags:write}.
     *
     * <p>Reads the {@code is_kill_switch} column rather than {@code type == KILL_SWITCH}, and the two are
     * deliberately allowed to differ: the column is the authorization fact and the type is the lifecycle
     * fact. A release flag can be marked as a kill switch during an incident — that is exactly what you
     * want when a half-rolled-out feature turns out to be the problem — without rewriting its type and
     * thereby removing it from the stale-flag report it still belongs in.
     */
    public boolean isOperationalSwitch() {
        return killSwitch || type.isOperational();
    }

    /** True when the flag is on for everyone with no targeting left to apply. */
    public boolean isFullyRolledOut() {
        return enabled && rolloutPercent >= 100 && rules.isEmpty();
    }
}
