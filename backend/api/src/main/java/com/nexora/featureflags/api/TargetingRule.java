package com.nexora.featureflags.api;

import java.util.List;
import java.util.Locale;

/**
 * One targeting rule: a dimension, an operator, values, and the answer to give when it matches.
 *
 * <h2>Why a rule carries a result rather than only a condition</h2>
 * So that both directions are expressible in one ordered list. {@code result = false} is a deny rule and
 * {@code result = true} is an allow rule, and because the list is ordered, "everybody in India except this
 * one account" is two rules rather than a boolean expression language. The alternative — conditions only,
 * with allow/deny inferred from position or from a separate list — is the design that ends up needing
 * precedence documentation nobody reads during an incident.
 *
 * @param dimension  what to match on
 * @param operator   how to compare
 * @param values     the comparison values; exactly one for {@code GTE}/{@code LT}
 * @param result     what to return when this rule matches
 * @param sortOrder  lower runs first; ties are broken by the database's own ordering, so a rule set that
 *                   depends on tie-breaking is a rule set with a bug
 */
public record TargetingRule(
        RuleDimension dimension,
        RuleOperator operator,
        List<String> values,
        boolean result,
        int sortOrder
) {

    /** Ceiling on values in one rule. A USER_ID allow-list is not a segmentation engine. */
    private static final int MAX_VALUES = 500;

    public TargetingRule {
        if (dimension == null || operator == null) {
            throw new IllegalArgumentException("A rule needs a dimension and an operator");
        }
        if (values == null || values.isEmpty()) {
            throw new IllegalArgumentException("A rule needs at least one value");
        }
        if (values.size() > MAX_VALUES) {
            throw new IllegalArgumentException(
                    "A rule may carry at most " + MAX_VALUES + " values, got " + values.size());
        }
        if (operator.requiresSingleValue() && values.size() != 1) {
            // GTE against a list is ambiguous — greater than all of them, or any of them? Refused here
            // rather than resolved by a convention nobody remembers.
            throw new IllegalArgumentException(
                    operator + " takes exactly one value, got " + values.size());
        }
        if (operator.requiresOrdering() && !dimension.isOrdered()) {
            // GTE on PLATFORM is meaningless. Refusing it at construction means the evaluator never has
            // to decide what an unordered comparison ought to do.
            throw new IllegalArgumentException(
                    operator + " is not meaningful for dimension " + dimension);
        }

        // Case is folded once, here, for the dimensions whose values are case-insensitive identifiers.
        // APP_VERSION is excluded because it is parsed rather than compared as text, and USER_ID because
        // a UUID's canonical form is already lower case and folding it would hide a malformed value.
        boolean foldCase = dimension == RuleDimension.PLATFORM
                || dimension == RuleDimension.COUNTRY
                || dimension == RuleDimension.REGION
                || dimension == RuleDimension.ROLE
                || dimension == RuleDimension.TRUST_LEVEL;
        values = foldCase
                ? values.stream().map(v -> v.trim().toUpperCase(Locale.ROOT)).toList()
                : values.stream().map(String::trim).toList();
    }

    /** The single value, for the ordered operators. */
    public String singleValue() {
        return values.get(0);
    }
}
