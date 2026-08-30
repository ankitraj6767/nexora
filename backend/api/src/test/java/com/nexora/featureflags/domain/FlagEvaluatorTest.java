package com.nexora.featureflags.domain;

import com.nexora.featureflags.api.EvaluationContext;
import com.nexora.featureflags.api.FlagDefinition;
import com.nexora.featureflags.api.FlagType;
import com.nexora.featureflags.api.RuleDimension;
import com.nexora.featureflags.api.RuleOperator;
import com.nexora.featureflags.api.TargetingRule;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link FlagEvaluator} — the decision logic behind every feature flag.
 *
 * <h2>Why this is a unit test and not a shell suite</h2>
 * Every property below is a combination of targeting inputs, and a shell suite can only observe them
 * through one composite status code. A rule set that decides correctly for the case somebody happened to
 * try, and incorrectly for the case they did not, produces a plausible boolean either way — so the
 * failures here are exactly the ones an end-to-end test cannot see.
 *
 * <p>Three of these assert something that would otherwise be a silent, high-consequence bug: the
 * missing-dimension behaviour of {@code NOT_IN}, the trust-level ordering, and the independence of
 * percentage buckets across flag keys.
 */
class FlagEvaluatorTest {

    private static final UUID ALICE = UUID.fromString("018f5b7c-0000-7000-8000-00000000000a");
    private static final UUID BOB = UUID.fromString("018f5b7c-0000-7000-8000-00000000000b");

    private static FlagDefinition flag(boolean enabled, int percent, TargetingRule... rules) {
        return new FlagDefinition("feature.test", FlagType.RELEASE, enabled, percent, false,
                List.of(rules));
    }

    private static EvaluationContext ctx(UUID userId) {
        return new EvaluationContext(
                Optional.ofNullable(userId), Optional.empty(), Optional.empty(),
                Optional.empty(), Optional.empty(), Set.of(), Optional.empty());
    }

    private static EvaluationContext ctx(UUID userId,
                                         String platform,
                                         String appVersion,
                                         String country,
                                         Set<Role> roles,
                                         NexoraPrincipal.TrustLevel trust) {
        return new EvaluationContext(
                Optional.ofNullable(userId),
                Optional.ofNullable(platform),
                Optional.ofNullable(appVersion),
                Optional.ofNullable(country),
                Optional.empty(),
                roles,
                Optional.ofNullable(trust));
    }

    @Nested
    @DisplayName("the master switch")
    class MasterSwitch {

        @Test
        @DisplayName("disabled beats every rule, which is what makes a kill switch one")
        void disabledBeatsAnAllowRule() {
            // The allow rule would match. It must not matter: pulling a kill switch has to be one column
            // and no reasoning about targeting.
            TargetingRule allowAlice = new TargetingRule(
                    RuleDimension.USER_ID, RuleOperator.IN, List.of(ALICE.toString()), true, 0);

            assertThat(FlagEvaluator.isEnabled(flag(false, 100, allowAlice), ctx(ALICE))).isFalse();
        }

        @Test
        @DisplayName("an unknown flag is off")
        void nullDefinitionIsOff() {
            // Fail-closed, and it covers two real cases: a typo in a call site (`serch.enabled`) must not
            // enable anything, and a flag deleted before its call site was removed must not turn the
            // feature on for everybody.
            assertThat(FlagEvaluator.isEnabled(null, ctx(ALICE))).isFalse();
            assertThat(FlagEvaluator.isEnabled(FlagDefinition.disabled("gone"), ctx(ALICE))).isFalse();
        }

        @Test
        void aNullContextIsOff() {
            assertThat(FlagEvaluator.isEnabled(flag(true, 100), null)).isFalse();
        }
    }

    @Nested
    @DisplayName("rules decide before the percentage")
    class Ordering {

        @Test
        @DisplayName("first match wins and evaluation stops")
        void firstMatchWins() {
            // Two rules both match Alice. The lower sortOrder must decide, and the second must never run.
            TargetingRule denyFirst = new TargetingRule(
                    RuleDimension.USER_ID, RuleOperator.IN, List.of(ALICE.toString()), false, 0);
            TargetingRule allowSecond = new TargetingRule(
                    RuleDimension.USER_ID, RuleOperator.IN, List.of(ALICE.toString()), true, 1);

            assertThat(FlagEvaluator.isEnabled(flag(true, 100, denyFirst, allowSecond), ctx(ALICE)))
                    .isFalse();
        }

        @Test
        @DisplayName("an explicit allow is not subject to the percentage dice roll")
        void allowRuleBypassesRollout() {
            // 0% rollout, but Alice is on the allow-list. This is the whole point of rules running first:
            // an internal tester must get the feature at 0%.
            TargetingRule allowAlice = new TargetingRule(
                    RuleDimension.USER_ID, RuleOperator.IN, List.of(ALICE.toString()), true, 0);

            assertThat(FlagEvaluator.isEnabled(flag(true, 0, allowAlice), ctx(ALICE))).isTrue();
        }

        @Test
        @DisplayName("an explicit deny survives a 100% rollout")
        void denyRuleBeatsFullRollout() {
            // One account reporting a bug can be excluded without touching the percentage.
            TargetingRule denyBob = new TargetingRule(
                    RuleDimension.USER_ID, RuleOperator.IN, List.of(BOB.toString()), false, 0);

            assertThat(FlagEvaluator.isEnabled(flag(true, 100, denyBob), ctx(BOB))).isFalse();
            assertThat(FlagEvaluator.isEnabled(flag(true, 100, denyBob), ctx(ALICE))).isTrue();
        }

        @Test
        void anUnmatchedRuleFallsThroughToThePercentage() {
            TargetingRule denyBob = new TargetingRule(
                    RuleDimension.USER_ID, RuleOperator.IN, List.of(BOB.toString()), false, 0);

            assertThat(FlagEvaluator.isEnabled(flag(true, 100, denyBob), ctx(ALICE))).isTrue();
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, denyBob), ctx(ALICE))).isFalse();
        }
    }

    @Nested
    @DisplayName("a dimension the caller cannot supply")
    class MissingDimension {

        @Test
        @DisplayName("NOT_IN does NOT match when the value is absent — the disclosure this prevents")
        void notInDoesNotMatchOnAMissingValue() {
            // The subtle one, and getting it wrong is a real geo-restriction bypass.
            //
            // "Everybody except India" is `COUNTRY NOT_IN [IN] -> true`. If a missing country satisfied
            // NOT_IN, then every caller whose country is unknown — every anonymous caller — would match
            // the rule and be allowed. The restriction would hold for exactly the accounts we know about
            // and fail open for everybody else.
            TargetingRule everybodyExceptIndia = new TargetingRule(
                    RuleDimension.COUNTRY, RuleOperator.NOT_IN, List.of("IN"), true, 0);

            EvaluationContext noCountry = ctx(ALICE);

            // Rule does not match, so it falls through to the percentage — which is 0.
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, everybodyExceptIndia), noCountry)).isFalse();
        }

        @Test
        void inDoesNotMatchOnAMissingValueEither() {
            TargetingRule inIndia = new TargetingRule(
                    RuleDimension.COUNTRY, RuleOperator.IN, List.of("IN"), true, 0);

            assertThat(FlagEvaluator.isEnabled(flag(true, 0, inIndia), ctx(ALICE))).isFalse();
        }

        @Test
        @DisplayName("an account with no roles satisfies NOT_IN, because it genuinely holds none")
        void roleNotInIsDifferentFromAMissingDimension() {
            // ROLE is distinguishable from the other dimensions: "holds no roles" is a real, known answer
            // rather than an absent one. So NOT_IN is satisfiable here where it is not for COUNTRY.
            TargetingRule notStaff = new TargetingRule(
                    RuleDimension.ROLE, RuleOperator.NOT_IN, List.of("MODERATOR"), true, 0);

            EvaluationContext noRoles = ctx(ALICE, null, null, null, Set.of(), null);
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, notStaff), noRoles)).isTrue();

            EvaluationContext moderator = ctx(ALICE, null, null, null, Set.of(Role.MODERATOR), null);
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, notStaff), moderator)).isFalse();
        }
    }

    @Nested
    @DisplayName("app version comparison")
    class VersionGating {

        @ParameterizedTest
        @CsvSource({
                // actual, threshold, expected for GTE
                "1.9.0,  1.9.0,  true",
                "1.10.0, 1.9.0,  true",
                "1.9.1,  1.9.0,  true",
                "1.8.9,  1.9.0,  false",
                "2.0.0,  1.9.0,  true",
                "1.4,    1.4.0,  true",
        })
        void gteComparesNumericallyNotLexically(String actual, String threshold, boolean expected) {
            // "1.10.0" < "1.9.0" as strings. A rollout gated on GTE 1.9.0 with a string comparison would
            // switch itself back OFF for every client that upgraded to 1.10 — appearing to work for weeks
            // and then reversing on the release meant to complete it.
            TargetingRule minVersion = new TargetingRule(
                    RuleDimension.APP_VERSION, RuleOperator.GTE, List.of(threshold), true, 0);

            EvaluationContext context = ctx(ALICE, "android", actual, null, Set.of(), null);
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, minVersion), context)).isEqualTo(expected);
        }

        @Test
        void ltIsTheStrictComplementOfGte() {
            TargetingRule below = new TargetingRule(
                    RuleDimension.APP_VERSION, RuleOperator.LT, List.of("2.0.0"), true, 0);

            assertThat(FlagEvaluator.isEnabled(flag(true, 0, below),
                    ctx(ALICE, "ios", "1.9.9", null, Set.of(), null))).isTrue();
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, below),
                    ctx(ALICE, "ios", "2.0.0", null, Set.of(), null))).isFalse();
        }

        @ParameterizedTest
        @ValueSource(strings = {"not-a-version", "1.2.3.4.5", "", "1..2", "-1.0.0", "1.4."})
        void anUnparseableVersionFailsTheRuleClosed(String malformed) {
            // Neither GTE nor LT may be satisfied by a version we cannot read. In particular LT must not
            // be satisfied by falling out of GTE, which is why the implementation returns an Optional
            // rather than a boolean.
            TargetingRule gte = new TargetingRule(
                    RuleDimension.APP_VERSION, RuleOperator.GTE, List.of("1.0.0"), true, 0);
            TargetingRule lt = new TargetingRule(
                    RuleDimension.APP_VERSION, RuleOperator.LT, List.of("9.0.0"), true, 0);

            EvaluationContext context = ctx(ALICE, "web", malformed, null, Set.of(), null);
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, gte), context)).isFalse();
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, lt), context)).isFalse();
        }
    }

    @Nested
    @DisplayName("trust level ordering")
    class TrustGating {

        @Test
        @DisplayName("TR is below every threshold, despite having the highest ordinal")
        void restrictedSatisfiesNoThreshold() {
            // The trap this asserts against: TrustLevel is declared T0(0), T1(1), T2(2), T3(3), TR(-1), so
            // TR — restricted, the LOWEST trust there is — has the HIGHEST ordinal. An ordinal comparison
            // would rank a restricted account above T3, and every rule written as "TRUST_LEVEL GTE T2" to
            // keep a feature away from new and abusive accounts would match exactly those accounts.
            TargetingRule trusted = new TargetingRule(
                    RuleDimension.TRUST_LEVEL, RuleOperator.GTE, List.of("T2"), true, 0);

            assertThat(FlagEvaluator.isEnabled(flag(true, 0, trusted),
                    ctx(ALICE, null, null, null, Set.of(), NexoraPrincipal.TrustLevel.TR)))
                    .as("a restricted account must not satisfy a trust threshold")
                    .isFalse();
        }

        @ParameterizedTest
        @CsvSource({
                "T0, false",
                "T1, false",
                "T2, true",
                "T3, true",
                "TR, false",
        })
        void gteFollowsTheDeclaredTrustScale(String actual, boolean expected) {
            TargetingRule trusted = new TargetingRule(
                    RuleDimension.TRUST_LEVEL, RuleOperator.GTE, List.of("T2"), true, 0);

            EvaluationContext context = ctx(ALICE, null, null, null, Set.of(),
                    NexoraPrincipal.TrustLevel.valueOf(actual));
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, trusted), context)).isEqualTo(expected);
        }
    }

    @Nested
    @DisplayName("percentage rollout")
    class Rollout {

        @Test
        @DisplayName("the same account gets the same answer every time")
        void bucketingIsStable() {
            // A random draw per request would flip a user in and out of a feature between page loads —
            // a broken product, and an experiment readout that means nothing.
            FlagDefinition definition = flag(true, 50);
            boolean first = FlagEvaluator.isEnabled(definition, ctx(ALICE));
            for (int i = 0; i < 50; i++) {
                assertThat(FlagEvaluator.isEnabled(definition, ctx(ALICE))).isEqualTo(first);
            }
        }

        @Test
        @DisplayName("an account is not in the same bucket for every flag")
        void bucketsAreIndependentAcrossFlags() {
            // Hashing the user id alone would put the same unlucky 10% into every staged rollout — they
            // would experience the product as permanently experimental, and any correlation between two
            // experiments would be an artefact of the bucketing rather than a finding.
            Set<Integer> buckets = new HashSet<>();
            for (int i = 0; i < 40; i++) {
                buckets.add(FlagEvaluator.bucketOf("feature.number." + i, ALICE));
            }
            assertThat(buckets)
                    .as("40 flag keys must not all map one account to the same bucket")
                    .hasSizeGreaterThan(20);
        }

        @Test
        void bucketsAreWithinRange() {
            for (int i = 0; i < 200; i++) {
                assertThat(FlagEvaluator.bucketOf("feature." + i, UUID.randomUUID())).isBetween(0, 99);
            }
        }

        @Test
        @DisplayName("100% is on for everybody, including anonymous")
        void fullRolloutReachesAnonymous() {
            assertThat(FlagEvaluator.isEnabled(flag(true, 100), EvaluationContext.anonymous())).isTrue();
        }

        @Test
        @DisplayName("a partial rollout is off for anonymous rather than randomised")
        void partialRolloutExcludesAnonymous() {
            // No stable identity means no stable bucket, and drawing randomly would reintroduce the
            // flip-flop. The consequence is real and is documented: a staged rollout of anything on a
            // pre-auth screen reaches nobody until it hits 100, so such a flag has to be targeted by
            // platform or app version instead.
            assertThat(FlagEvaluator.isEnabled(flag(true, 99), EvaluationContext.anonymous())).isFalse();
        }

        @Test
        void zeroPercentIsOffAndHundredIsOn() {
            assertThat(FlagEvaluator.isEnabled(flag(true, 0), ctx(ALICE))).isFalse();
            assertThat(FlagEvaluator.isEnabled(flag(true, 100), ctx(ALICE))).isTrue();
        }

        @Test
        @DisplayName("the rollout is roughly the requested proportion")
        void distributionIsApproximatelyCorrect() {
            // Not a statistical test, a sanity check: a bucket function that returned a constant would
            // pass every assertion above. 1000 accounts at 30% should land well inside 20–40%.
            int enabled = 0;
            FlagDefinition definition = flag(true, 30);
            for (int i = 0; i < 1000; i++) {
                if (FlagEvaluator.isEnabled(definition, ctx(UUID.randomUUID()))) {
                    enabled++;
                }
            }
            assertThat(enabled).isBetween(200, 400);
        }
    }

    @Nested
    @DisplayName("rule construction refuses what the evaluator should never see")
    class Construction {

        @Test
        void orderedOperatorsRequireAnOrderedDimension() {
            // GTE on PLATFORM is meaningless. Refused at construction so the evaluator never has to
            // decide what an unordered comparison ought to do.
            assertThat(org.assertj.core.api.Assertions.catchThrowable(() -> new TargetingRule(
                    RuleDimension.PLATFORM, RuleOperator.GTE, List.of("android"), true, 0)))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void orderedOperatorsTakeExactlyOneValue() {
            // "GTE [1.0, 2.0]" is ambiguous — greater than all, or any?
            assertThat(org.assertj.core.api.Assertions.catchThrowable(() -> new TargetingRule(
                    RuleDimension.APP_VERSION, RuleOperator.GTE, List.of("1.0.0", "2.0.0"), true, 0)))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void aRuleNeedsAtLeastOneValue() {
            assertThat(org.assertj.core.api.Assertions.catchThrowable(() -> new TargetingRule(
                    RuleDimension.PLATFORM, RuleOperator.IN, List.of(), true, 0)))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void aRolloutPercentOutsideZeroToHundredIsRefused() {
            assertThat(org.assertj.core.api.Assertions.catchThrowable(
                    () -> flag(true, 101))).isInstanceOf(IllegalArgumentException.class);
            assertThat(org.assertj.core.api.Assertions.catchThrowable(
                    () -> flag(true, -1))).isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        @DisplayName("platform and country matching is case-insensitive on both sides")
        void caseIsFoldedOnce() {
            TargetingRule android = new TargetingRule(
                    RuleDimension.PLATFORM, RuleOperator.IN, List.of("Android"), true, 0);

            assertThat(FlagEvaluator.isEnabled(flag(true, 0, android),
                    ctx(ALICE, "ANDROID", null, null, Set.of(), null))).isTrue();
            assertThat(FlagEvaluator.isEnabled(flag(true, 0, android),
                    ctx(ALICE, "ios", null, null, Set.of(), null))).isFalse();
        }
    }
}
