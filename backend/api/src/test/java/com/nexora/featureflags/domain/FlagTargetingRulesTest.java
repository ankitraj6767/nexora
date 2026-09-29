package com.nexora.featureflags.domain;

import com.nexora.featureflags.api.EvaluationContext;
import com.nexora.featureflags.api.FlagDefinition;
import com.nexora.featureflags.api.FlagType;
import com.nexora.featureflags.api.RuleDimension;
import com.nexora.featureflags.api.RuleOperator;
import com.nexora.featureflags.api.TargetingRule;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyRegion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Targeting rules as the admin editor writes them: {@link FlagRuleValidator} turns the operator's list into rules, and
 * {@link FlagEvaluator} must then decide exactly what the list says, in the order it says it.
 *
 * <p>{@code FlagEvaluatorTest} covers the evaluator's own semantics on hand-built rules. This covers the path a real
 * rule takes — through validation and normalisation — because a validator that normalised a value differently from
 * how the evaluator compares it would save a rule that silently never matches.
 */
@DisplayName("feature flag targeting rules")
class FlagTargetingRulesTest {

    private static final UUID ALICE = UUID.fromString("018f5b7c-0000-7000-8000-00000000000a");
    private static final UUID BOB = UUID.fromString("018f5b7c-0000-7000-8000-00000000000b");

    private static FlagRuleValidator.RuleInput rule(String dimension, String operator, boolean result,
                                                    String... values) {
        return new FlagRuleValidator.RuleInput(dimension, operator, List.of(values), result);
    }

    private static FlagDefinition flag(boolean enabled, int percent, List<TargetingRule> rules) {
        return new FlagDefinition("feature.targeted", FlagType.RELEASE, enabled, percent, false, rules);
    }

    private static EvaluationContext ctx(UUID user, String platform, String version, String country) {
        return new EvaluationContext(Optional.ofNullable(user), Optional.ofNullable(platform),
                Optional.ofNullable(version), Optional.ofNullable(country), Optional.empty(), Set.of(),
                Optional.empty());
    }

    private static void assertRefused(List<FlagRuleValidator.RuleInput> rules, String field) {
        assertThatThrownBy(() -> FlagRuleValidator.validate(rules))
                .isInstanceOfSatisfying(NexoraException.class, e -> {
                    assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
                    assertThat(e.details()).extracting(NexoraException.FieldError::field).containsExactly(field);
                });
    }

    @Nested
    @DisplayName("evaluation precedence")
    class Precedence {

        @Test
        @DisplayName("master switch, then rules in list order (first match wins), then the percentage")
        void masterThenFirstMatchThenPercentage() {
            List<TargetingRule> rules = FlagRuleValidator.validate(List.of(
                    rule("USER_ID", "IN", false, BOB.toString()),       // Bob excluded first
                    rule("COUNTRY", "IN", true, "in"),                  // then everyone in India
                    rule("PLATFORM", "IN", false, "ios")));             // iOS off, reached only outside India

            // Master switch off: no rule is consulted.
            assertThat(FlagEvaluator.isEnabled(flag(false, 100, rules), ctx(ALICE, "web", null, "IN"))).isFalse();

            FlagDefinition live = flag(true, 0, rules);
            // Bob in India: the deny rule comes first, so India's allow never gets a say.
            assertThat(FlagEvaluator.isEnabled(live, ctx(BOB, "web", null, "IN"))).isFalse();
            // Alice in India on iOS: the country allow is earlier than the iOS deny.
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, "ios", null, "IN"))).isTrue();
            // Alice elsewhere on iOS: iOS deny.
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, "ios", null, "DE"))).isFalse();
            // Alice elsewhere on web: nothing matches, so the percentage (0%) decides.
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, "web", null, "DE"))).isFalse();
            assertThat(FlagEvaluator.isEnabled(flag(true, 100, rules), ctx(ALICE, "web", null, "DE"))).isTrue();
        }

        @Test
        @DisplayName("reordering the same rules changes the answer, which is why PUT replaces the list whole")
        void orderIsTheContract() {
            List<FlagRuleValidator.RuleInput> denyFirst = List.of(
                    rule("PLATFORM", "IN", false, "android"),
                    rule("USER_ID", "IN", true, ALICE.toString()));
            List<FlagRuleValidator.RuleInput> allowFirst = List.of(denyFirst.get(1), denyFirst.get(0));
            EvaluationContext aliceOnAndroid = ctx(ALICE, "android", null, null);

            assertThat(FlagEvaluator.isEnabled(flag(true, 0, FlagRuleValidator.validate(denyFirst)), aliceOnAndroid))
                    .isFalse();
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, FlagRuleValidator.validate(allowFirst)), aliceOnAndroid))
                    .isTrue();
            assertThat(FlagRuleValidator.validate(allowFirst)).extracting(TargetingRule::sortOrder)
                    .containsExactly(0, 1);
        }

        @Test
        @DisplayName("an app-version range is two deny rules in front of the rollout")
        void versionRange() {
            List<TargetingRule> rules = FlagRuleValidator.validate(List.of(
                    rule("APP_VERSION", "LT", false, "1.4.0"),   // below the minimum: off
                    rule("APP_VERSION", "GTE", false, "2.0.0"))); // at or above the maximum: off
            FlagDefinition live = flag(true, 100, rules);

            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, "android", "1.3.9", null))).isFalse();
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, "android", "1.4.0", null))).isTrue();
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, "android", "1.10.2", null))).isTrue();
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, "android", "2.0.0", null))).isFalse();
            // No version header: neither deny matches, so the rollout decides — a web client is not version-gated.
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, "web", null, null))).isTrue();
        }

        @Test
        @DisplayName("an account allow-list reaches its accounts at 0% and nobody else")
        void allowListAtZero() {
            FlagDefinition live = flag(true, 0,
                    FlagRuleValidator.validate(List.of(rule("USER_ID", "IN", true, ALICE.toString().toUpperCase()))));
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, null, null, null))).isTrue();
            assertThat(FlagEvaluator.isEnabled(live, ctx(BOB, null, null, null))).isFalse();
            assertThat(FlagEvaluator.isEnabled(live, EvaluationContext.anonymous())).isFalse();
        }

        @Test
        @DisplayName("a country exclusion does not let an account with no country in")
        void unknownCountryIsNotOutsideTheExclusion() {
            FlagDefinition live = flag(true, 0,
                    FlagRuleValidator.validate(List.of(rule("COUNTRY", "NOT_IN", true, "DE"))));
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, null, null, "FR"))).isTrue();
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, null, null, "DE"))).isFalse();
            assertThat(FlagEvaluator.isEnabled(live, ctx(ALICE, null, null, null))).isFalse();
        }

        @Test
        @DisplayName("the evaluation context takes the country from the principal, never a header")
        void countryComesFromThePrincipal() {
            NexoraPrincipal principal = new NexoraPrincipal(ALICE, null, Set.of(), Set.of(),
                    NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "hi-IN", "in");
            EvaluationContext context = EvaluationContext.of(principal, "android", "1.4.0", null, null);
            assertThat(context.countryCode()).contains("IN");

            FlagDefinition india = flag(true, 0,
                    FlagRuleValidator.validate(List.of(rule("COUNTRY", "IN", true, "IN"))));
            assertThat(FlagEvaluator.isEnabled(india, context)).isTrue();
            // An anonymous caller has no account, so no country, whatever it sends.
            assertThat(EvaluationContext.of(null, "web", null, "IN", null).countryCode()).isEmpty();
        }
    }

    @Nested
    @DisplayName("validation")
    class Validation {

        @Test
        @DisplayName("values are normalised to the form the evaluator compares")
        void normalises() {
            List<TargetingRule> rules = FlagRuleValidator.validate(List.of(
                    rule("platform", "in", true, " IOS ", "web", "web"),
                    rule("COUNTRY", "NOT_IN", false, "gb"),
                    rule("ROLE", "IN", true, "moderator"),
                    rule("TRUST_LEVEL", "GTE", true, "t2")));
            assertThat(rules.get(0).values()).containsExactly("IOS", "WEB");
            assertThat(rules.get(1).values()).containsExactly("GB");
            assertThat(rules.get(2).values()).containsExactly("MODERATOR");
            assertThat(rules.get(3).values()).containsExactly("T2");
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, List.of(rules.get(0))), ctx(ALICE, "ios", null, null)))
                    .isTrue();
        }

        @Test
        @DisplayName("an empty list clears targeting")
        void emptyClears() {
            assertThat(FlagRuleValidator.validate(List.of())).isEmpty();
            assertThat(FlagRuleValidator.validate(null)).isEmpty();
        }

        @ParameterizedTest(name = "{0} {1} {2} is refused on {3}")
        @CsvSource({
                "PLATFORM,     IN,     windows,      values",
                "PLATFORM,     GTE,    ios,          operator",
                "COUNTRY,      IN,     XX,           values",
                "COUNTRY,      IN,     IND,          values",
                "APP_VERSION,  IN,     1.4.0,        operator",
                "APP_VERSION,  GTE,    1.4.x,        values",
                "USER_ID,      IN,     not-a-uuid,   values",
                "ROLE,         IN,     WIZARD,       values",
                "TRUST_LEVEL,  GTE,    T9,           values",
                "REGION,       IN,     MARS,         values",
                "HANDLE,       IN,     alice,        dimension",
                "PLATFORM,     LIKE,   ios,          operator"
        })
        void refusesBadValues(String dimension, String operator, String value, String field) {
            assertRefused(List.of(rule(dimension, operator, true, value)), "rules[0]." + field);
        }

        @Test
        @DisplayName("a missing result, an empty value list and a list for GTE are refused")
        void refusesShapes() {
            assertRefused(List.of(new FlagRuleValidator.RuleInput("PLATFORM", "IN", List.of("ios"), null)),
                    "rules[0].result");
            assertRefused(List.of(rule("PLATFORM", "IN", true, " ")), "rules[0].values");
            assertRefused(List.of(rule("APP_VERSION", "GTE", true, "1.0.0", "2.0.0")), "rules[0].values");
        }

        @Test
        @DisplayName("the account list and the rule count are capped")
        void caps() {
            String[] tooMany = new String[FlagRuleValidator.MAX_ACCOUNT_IDS + 1];
            for (int i = 0; i < tooMany.length; i++) {
                tooMany[i] = new UUID(0x018f5b7c00007000L, 0x8000000000000000L + i).toString();
            }
            assertRefused(List.of(rule("USER_ID", "IN", true, tooMany)), "rules[0].values");
            assertThat(FlagRuleValidator.validate(List.of(rule("USER_ID", "IN", true,
                    Arrays.copyOf(tooMany, FlagRuleValidator.MAX_ACCOUNT_IDS))))).hasSize(1);

            List<FlagRuleValidator.RuleInput> fiftyOne =
                    Collections.nCopies(FlagRuleValidator.MAX_RULES + 1, rule("PLATFORM", "IN", true, "web"));
            assertRefused(fiftyOne, "rules");
        }

        @Test
        @DisplayName("the region vocabulary matches PrivacyRegion, which featureflags cannot import")
        void regionsMatchPrivacy() {
            assertThat(FlagRuleValidator.REGIONS).isEqualTo(
                    Arrays.stream(PrivacyRegion.values()).map(Enum::name).collect(Collectors.toSet()));
            assertThat(FlagRuleValidator.PLATFORMS).containsExactlyInAnyOrder("ios", "android", "web");
        }

        @Test
        @DisplayName("every validated rule survives TargetingRule's own invariants")
        void producesValidRules() {
            List<TargetingRule> rules = FlagRuleValidator.validate(List.of(
                    rule("APP_VERSION", "GTE", true, "1.4.0")));
            assertThat(rules.get(0).dimension()).isEqualTo(RuleDimension.APP_VERSION);
            assertThat(rules.get(0).operator()).isEqualTo(RuleOperator.GTE);
            assertThat(rules.get(0).result()).isTrue();
        }
    }
}
