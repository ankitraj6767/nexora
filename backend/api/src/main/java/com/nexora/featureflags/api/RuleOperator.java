package com.nexora.featureflags.api;

import java.util.Locale;
import java.util.Optional;

/**
 * How a rule compares. Matches {@code featureflags_rule_operator_valid} in {@code V1010}.
 *
 * <p>Four operators, deliberately. Every additional one is a comparison somebody has to reason about
 * during an incident, and the set below covers staged rollout, exclusion and version gating — which is
 * everything the flags seeded in {@code V1011} need.
 */
public enum RuleOperator {

    /** The context's value is one of the rule's values. */
    IN,

    /**
     * The context's value is not one of the rule's values.
     *
     * <p>Note this is <em>not</em> the negation of {@link #IN} when the context has no value for the
     * dimension: both are false in that case. See {@code FlagEvaluator} — a rule on a dimension the caller
     * cannot supply must not match, in either direction, or an anonymous caller would satisfy every
     * {@code NOT_IN} rule and walk into rollouts they were excluded from.
     */
    NOT_IN,

    /** The context's value is greater than or equal to the rule's single value. Ordered dimensions only. */
    GTE,

    /** The context's value is strictly less than the rule's single value. Ordered dimensions only. */
    LT;

    /** Whether this operator needs an ordered dimension to be meaningful. */
    public boolean requiresOrdering() {
        return this == GTE || this == LT;
    }

    /**
     * Whether this operator takes exactly one value.
     *
     * <p>{@code GTE} against a list is ambiguous — greater than all of them, or any of them? Refused at
     * write time rather than resolved by a convention nobody remembers.
     */
    public boolean requiresSingleValue() {
        return requiresOrdering();
    }

    public static Optional<RuleOperator> parse(String value) {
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
