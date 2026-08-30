package com.nexora.featureflags.api;

import java.util.Locale;
import java.util.Optional;

/**
 * What a targeting rule may match on. A closed set, matching the
 * {@code featureflags_rule_dimension_valid} check constraint in {@code V1010}.
 *
 * <h2>Why closed</h2>
 * An open dimension set — "match on any attribute you can name" — turns a flag table into an
 * un-reviewable policy engine, and the attributes available drift with whatever the request happened to
 * carry. Every value here is also a component of {@link EvaluationContext}, so a rule can only target
 * something the evaluator is guaranteed to have.
 *
 * <p>Note what is absent: nothing content-derived, and nothing a client can assert about itself beyond
 * platform and app version. Country and region come from the account.
 */
public enum RuleDimension {

    /**
     * An explicit allow or deny list of account ids.
     *
     * <p>The escape hatch that makes staged rollout usable: internal accounts get the feature at 0%,
     * and one account reporting a bug can be excluded without touching the percentage.
     */
    USER_ID,

    /** {@code android}, {@code ios}, {@code web}, {@code admin}. */
    PLATFORM,

    /**
     * Client app version, compared with {@link AppVersion} semantics.
     *
     * <p>The only dimension where {@link RuleOperator#GTE} and {@link RuleOperator#LT} are meaningful, and
     * the reason they exist at all: a feature needing client support has to be gated on "1.4.0 or later",
     * and a string comparison gets that wrong for 1.10 versus 1.9.
     */
    APP_VERSION,

    /** ISO-3166 alpha-2, from the account. Never from a header. */
    COUNTRY,

    /** Role held right now. The one multi-valued dimension — see {@link EvaluationContext#hasAnyRole}. */
    ROLE,

    /**
     * Trust level, for a feature that should not be offered to a brand-new unverified account.
     *
     * <p>Compared by ordinal with {@code GTE}/{@code LT}, because T0…T3 is an ordered scale and "T2 or
     * above" is the question anybody actually asks.
     */
    TRUST_LEVEL,

    /** The account's data region. */
    REGION;

    /** Whether {@code GTE} and {@code LT} mean anything for this dimension. */
    public boolean isOrdered() {
        return this == APP_VERSION || this == TRUST_LEVEL;
    }

    public static Optional<RuleDimension> parse(String value) {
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
