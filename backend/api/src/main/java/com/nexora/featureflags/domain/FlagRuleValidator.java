package com.nexora.featureflags.domain;

import com.nexora.featureflags.api.AppVersion;
import com.nexora.featureflags.api.RuleDimension;
import com.nexora.featureflags.api.RuleOperator;
import com.nexora.featureflags.api.TargetingRule;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

/**
 * Turns an operator's rule list into {@link TargetingRule}s, or refuses it with a field-level reason.
 *
 * <p>Pure: no Spring, no database. {@link TargetingRule}'s constructor already refuses shapes that are meaningless
 * everywhere (an ordered operator on an unordered dimension, a list for {@code GTE}); this adds what an operator can
 * get wrong about a <em>value</em> — a platform nobody sends, a country that is not a country, a version that does
 * not parse, an account id that is not an id. The evaluator fails closed on all of those, which is safe and
 * useless: a rule that can never match is a rule the operator believes is doing something.
 *
 * <h2>Per dimension</h2>
 * <ul>
 *   <li>{@code USER_ID} — {@code IN}/{@code NOT_IN}, account UUIDs, at most {@link #MAX_ACCOUNT_IDS}.</li>
 *   <li>{@code PLATFORM} — {@code IN}/{@code NOT_IN}, {@code ios}, {@code android}, {@code web}.</li>
 *   <li>{@code COUNTRY} — {@code IN}/{@code NOT_IN}, ISO-3166 alpha-2. Matched against the account's declared
 *       country from the principal, never a header.</li>
 *   <li>{@code APP_VERSION} — {@code GTE} (minimum, inclusive) or {@code LT} (maximum, exclusive) only, one
 *       version each. A range is two rules; see the class javadoc on {@code FlagEvaluator} for why there is no
 *       "and".</li>
 *   <li>{@code ROLE}, {@code TRUST_LEVEL}, {@code REGION} — accepted so a rule set written before this editor
 *       existed round-trips unchanged, each validated against its closed vocabulary.</li>
 * </ul>
 */
public final class FlagRuleValidator {

    /** Rules per flag. First-match-wins over more than this is not something anyone can predict at speed. */
    public static final int MAX_RULES = 50;

    /** Account ids in one rule. The same ceiling {@link TargetingRule} enforces; an allow-list, not a segment. */
    public static final int MAX_ACCOUNT_IDS = 500;

    /** Values in any other rule. */
    public static final int MAX_VALUES = 250;

    static final Set<String> PLATFORMS = Set.of("ios", "android", "web");

    /** {@code PrivacyRegion} names. Copied because featureflags depends on no module; pinned by a test. */
    static final Set<String> REGIONS = Set.of("EU_UK", "IN", "US_STATE", "ROW");

    private static final Set<String> COUNTRIES = Set.of(Locale.getISOCountries());

    private FlagRuleValidator() {
    }

    /** One rule as an operator wrote it. Strings, so every refusal can name the field it is about. */
    public record RuleInput(String dimension, String operator, List<String> values, Boolean result) {
    }

    /**
     * @return the rules in the order given, {@code sortOrder} set from the position
     * @throws NexoraException {@code VALIDATION_FAILED} on field {@code rules[i].<field>} for the first problem found
     */
    public static List<TargetingRule> validate(List<RuleInput> inputs) {
        List<RuleInput> rules = inputs == null ? List.of() : inputs;
        if (rules.size() > MAX_RULES) {
            throw NexoraException.validation("rules", "TOO_MANY",
                    "A flag can have at most " + MAX_RULES + " targeting rules.");
        }
        List<TargetingRule> out = new ArrayList<>(rules.size());
        for (int i = 0; i < rules.size(); i++) {
            out.add(validateOne(rules.get(i), i));
        }
        return List.copyOf(out);
    }

    private static TargetingRule validateOne(RuleInput input, int index) {
        String at = "rules[" + index + "]";
        if (input == null) {
            throw NexoraException.validation(at, "REQUIRED", "Rule " + (index + 1) + " is empty.");
        }
        RuleDimension dimension = RuleDimension.parse(input.dimension()).orElseThrow(() ->
                NexoraException.validation(at + ".dimension", "UNKNOWN",
                        "Choose what the rule matches on: account, platform, country, app version, role, trust "
                                + "level or region."));
        RuleOperator operator = RuleOperator.parse(input.operator()).orElseThrow(() ->
                NexoraException.validation(at + ".operator", "UNKNOWN", "The operator is IN, NOT_IN, GTE or LT."));
        if (input.result() == null) {
            throw NexoraException.validation(at + ".result", "REQUIRED",
                    "Say whether a match turns the flag on or off.");
        }
        List<String> values = clean(input.values());
        if (values.isEmpty()) {
            throw NexoraException.validation(at + ".values", "REQUIRED", "A rule needs at least one value.");
        }

        boolean ordered = operator.requiresOrdering();
        switch (dimension) {
            case APP_VERSION -> {
                if (!ordered) {
                    throw NexoraException.validation(at + ".operator", "NOT_ALLOWED",
                            "An app-version rule is a minimum (GTE) or a maximum (LT), not a list.");
                }
            }
            case TRUST_LEVEL -> {
                // Both list and ordered forms are meaningful for an ordered scale.
            }
            default -> {
                if (ordered) {
                    throw NexoraException.validation(at + ".operator", "NOT_ALLOWED",
                            operator + " only applies to app version and trust level.");
                }
            }
        }
        if (ordered && values.size() != 1) {
            throw NexoraException.validation(at + ".values", "SINGLE_VALUE", operator + " takes exactly one value.");
        }
        int cap = dimension == RuleDimension.USER_ID ? MAX_ACCOUNT_IDS : MAX_VALUES;
        if (values.size() > cap) {
            throw NexoraException.validation(at + ".values", "TOO_MANY",
                    "A rule can list at most " + cap + " values.");
        }

        List<String> normalised = new ArrayList<>(values.size());
        for (String value : values) {
            normalised.add(normalise(dimension, value, at + ".values"));
        }
        try {
            return new TargetingRule(dimension, operator, List.copyOf(new LinkedHashSet<>(normalised)),
                    input.result(), index);
        } catch (IllegalArgumentException e) {
            // Everything TargetingRule refuses is checked above; this is the backstop for a rule added there later.
            throw NexoraException.validation(at, "INVALID", e.getMessage());
        }
    }

    private static String normalise(RuleDimension dimension, String value, String field) {
        return switch (dimension) {
            case USER_ID -> {
                try {
                    // Canonical lower-case form, which is what EvaluationContext presents.
                    yield UUID.fromString(value).toString();
                } catch (IllegalArgumentException e) {
                    throw NexoraException.validation(field, "NOT_AN_ACCOUNT_ID",
                            "\"" + truncate(value) + "\" is not an account id.");
                }
            }
            case PLATFORM -> {
                String platform = value.toLowerCase(Locale.ROOT);
                if (!PLATFORMS.contains(platform)) {
                    throw NexoraException.validation(field, "UNKNOWN_PLATFORM", "The platform is ios, android or web.");
                }
                yield platform;
            }
            case COUNTRY -> {
                String country = value.toUpperCase(Locale.ROOT);
                if (!COUNTRIES.contains(country)) {
                    throw NexoraException.validation(field, "UNKNOWN_COUNTRY",
                            "\"" + truncate(value) + "\" is not an ISO-3166 two-letter country code.");
                }
                yield country;
            }
            case APP_VERSION -> {
                if (AppVersion.parse(value).isEmpty()) {
                    throw NexoraException.validation(field, "NOT_A_VERSION",
                            "\"" + truncate(value) + "\" is not a version like 1.4.0.");
                }
                yield value;
            }
            case ROLE -> {
                yield Role.parse(value).map(Enum::name).orElseThrow(() -> NexoraException.validation(field,
                        "UNKNOWN_ROLE", "\"" + truncate(value) + "\" is not a role."));
            }
            case TRUST_LEVEL -> {
                try {
                    yield NexoraPrincipal.TrustLevel.valueOf(value.toUpperCase(Locale.ROOT)).name();
                } catch (IllegalArgumentException e) {
                    throw NexoraException.validation(field, "UNKNOWN_TRUST_LEVEL",
                            "The trust level is T0, T1, T2, T3 or TR.");
                }
            }
            case REGION -> {
                String region = value.toUpperCase(Locale.ROOT);
                if (!REGIONS.contains(region)) {
                    throw NexoraException.validation(field, "UNKNOWN_REGION",
                            "The region is EU_UK, IN, US_STATE or ROW.");
                }
                yield region;
            }
        };
    }

    private static List<String> clean(List<String> values) {
        if (values == null) {
            return List.of();
        }
        List<String> out = new ArrayList<>(values.size());
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                out.add(value.strip());
            }
        }
        return out;
    }

    private static String truncate(String value) {
        return value.length() > 40 ? value.substring(0, 40) + "…" : value;
    }
}
