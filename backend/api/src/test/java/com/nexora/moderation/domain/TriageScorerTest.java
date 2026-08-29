package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link TriageScorer}: what decides the order a human sees reports in.
 *
 * <h2>Why the queue order is worth unit-testing</h2>
 * A triage score is not a display detail. It decides which report a reviewer opens first, so a scoring bug
 * costs review time on the wrong cases while the right ones age past their SLA — and it does so invisibly,
 * because the queue still looks healthy and every case still gets reviewed eventually. There is no end-to-end
 * assertion that can see it: the smoke suite files one report at a time and claims it.
 *
 * <p>The tests are written against <em>properties</em>: bounded, monotonic in each signal, saturating where the
 * javadoc says it saturates, and reserving 100 for genuine escalation. Pinning exact scores would fail on every
 * deliberate weight change in {@code moderation_policy.triage_weights} while catching none of the errors that
 * actually matter.
 */
class TriageScorerTest {

    private final TriageScorer scorer = new TriageScorer();

    /**
     * A policy with one weight at 100 and the rest zero, so the score is one term.
     *
     * <p>Same technique as {@code FeedRankerTest}: a composite of ten weighted terms cannot be reasoned about
     * from the outside, and a term returning a constant is indistinguishable from one returning a value.
     */
    private static PolicyCatalogue.Policy policyWithOnly(String signal) {
        return policy(Map.of(signal, 100));
    }

    private static PolicyCatalogue.Policy policy(Map<String, Integer> weights) {
        Map<ReportReason, PolicyCatalogue.ReasonPolicy> reasons = new EnumMap<>(ReportReason.class);
        for (ReportReason reason : ReportReason.values()) {
            reasons.put(reason, new PolicyCatalogue.ReasonPolicy(
                    reason, severityFor(reason), Duration.ofHours(4), null, null));
        }
        return new PolicyCatalogue.Policy(1, Instant.EPOCH, null, reasons, weights);
    }

    /** A stand-in severity so a test can vary it independently of the shipped policy. */
    private static int severityFor(ReportReason reason) {
        return switch (reason) {
            case NON_CONSENSUAL_INTIMATE_IMAGERY, VIOLENT_THREAT, HUMAN_EXPLOITATION,
                 SELF_HARM_OR_SUICIDE, UNDERAGE_USER -> 5;
            case SPAM, INTELLECTUAL_PROPERTY, FAKE_ENGAGEMENT, SOMETHING_ELSE -> 2;
            case OFF_TOPIC_OR_COMMUNITY_RULE -> 1;
            default -> 4;
        };
    }

    private static TriageScorer.Signals signals() {
        return new TriageScorer.Signals(1, false, 0, 0, 0, false, 0, false, 0);
    }

    // ------------------------------------------------------------------ escalation

    @Nested
    @DisplayName("immediate escalation")
    class Escalation {

        /**
         * An escalating reason is not scored at all. That is the property that stops a computed score from
         * ever lowering the priority of child safety or violent extremism — including a computed score of
         * zero, which is what "all signals unknown" produces for a first report.
         */
        @ParameterizedTest
        @EnumSource(ReportReason.class)
        void anEscalatingReasonBypassesScoringEntirely(ReportReason reason) {
            if (!reason.isImmediateEscalation()) {
                return;
            }
            // Every weight zero, which would otherwise produce a score of 0.
            int score = scorer.score(reason, policy(Map.of()), signals());
            assertThat(score)
                    .as("%s must not be scored", reason)
                    .isEqualTo(TriageScorer.IMMEDIATE_SCORE);
        }

        @Test
        void exactlyTwoReasonsEscalateImmediately() {
            long escalating = java.util.Arrays.stream(ReportReason.values())
                    .filter(ReportReason::isImmediateEscalation)
                    .count();
            assertThat(escalating).isEqualTo(2);
            assertThat(ReportReason.CHILD_SAFETY.isImmediateEscalation()).isTrue();
            assertThat(ReportReason.TERRORISM_OR_VIOLENT_EXTREMISM.isImmediateEscalation()).isTrue();
        }

        /**
         * 100 is reserved. A computed score caps at 99 so that no log line or dashboard can confuse a
         * high-scoring ordinary case with a genuine escalation.
         */
        @Test
        void aComputedScoreNeverReachesTheEscalationValue() {
            Map<String, Integer> everythingMaxed = Map.of(
                    "severityNorm", 100,
                    "velocityNorm", 100,
                    "victimVulnerability", 100,
                    "subjectHistory", 100,
                    "reporterCredibility", 100,
                    "contentReach", 100,
                    "relationshipSignal", 100,
                    "accountRiskSignal", 100,
                    "duplicateContentSignal", 100);

            TriageScorer.Signals worst = new TriageScorer.Signals(
                    10_000, true, 100, 1.0, 1_000_000_000L, true, 1.0, true, 0);

            int score = scorer.score(ReportReason.HATE_SPEECH, policy(everythingMaxed), worst);
            assertThat(score)
                    .isLessThan(TriageScorer.IMMEDIATE_SCORE)
                    .isEqualTo(99);
        }
    }

    // ------------------------------------------------------------------ bounds

    @Nested
    @DisplayName("bounds")
    class Bounds {

        /** Every score is a percentage-like 0..99, whatever the signals say. */
        @Test
        void isAlwaysWithinRangeEvenForAbsurdSignals() {
            TriageScorer.Signals absurd = new TriageScorer.Signals(
                    Integer.MAX_VALUE, true, Double.MAX_VALUE, 1.0, Long.MAX_VALUE,
                    true, 1.0, true, 1.0);

            for (ReportReason reason : ReportReason.values()) {
                int score = scorer.score(reason, policy(Map.of("severityNorm", 100)), absurd);
                assertThat(score).as("%s", reason).isBetween(0, TriageScorer.IMMEDIATE_SCORE);
            }
        }

        /** Negative signals cannot drive the score below zero. */
        @Test
        void clampsAtZeroWhenTheAbusePenaltyDominates() {
            Map<String, Integer> abuseOnly = Map.of("reporterAbuseSignal", -100);
            TriageScorer.Signals abusive = new TriageScorer.Signals(1, false, 0, 0, 0, false, 0, false, 1.0);

            assertThat(scorer.score(ReportReason.SPAM, policy(abuseOnly), abusive)).isZero();
        }

        /** An unweighted signal contributes nothing, so a policy that omits one is not a crash. */
        @Test
        void anUnweightedSignalContributesNothing() {
            assertThat(scorer.score(ReportReason.SPAM, policy(Map.of()), signals())).isZero();
        }
    }

    // ------------------------------------------------------------------ terms

    @Nested
    @DisplayName("severity")
    class Severity {

        private final PolicyCatalogue.Policy policy = policyWithOnly("severityNorm");

        @Test
        void raisesTheScoreWithTheReasonsSeverity() {
            int low = scorer.score(ReportReason.OFF_TOPIC_OR_COMMUNITY_RULE, policy, signals());
            int medium = scorer.score(ReportReason.SPAM, policy, signals());
            int high = scorer.score(ReportReason.HATE_SPEECH, policy, signals());
            int critical = scorer.score(ReportReason.VIOLENT_THREAT, policy, signals());

            assertThat(low).isLessThan(medium);
            assertThat(medium).isLessThan(high);
            assertThat(high).isLessThan(critical);
        }

        /**
         * Severity 1 normalises to zero, not to a floor. That is deliberate — the lowest-severity reason
         * should get no boost from severity at all — and is asserted so nobody "fixes" it into a minimum.
         */
        @Test
        void theLowestSeverityContributesNothing() {
            assertThat(scorer.score(ReportReason.OFF_TOPIC_OR_COMMUNITY_RULE, policy, signals()))
                    .isZero();
        }
    }

    @Nested
    @DisplayName("velocity")
    class Velocity {

        private final PolicyCatalogue.Policy policy = policyWithOnly("velocityNorm");

        private int score(int reporters) {
            return scorer.score(ReportReason.SPAM, policy,
                    new TriageScorer.Signals(reporters, false, 0, 0, 0, false, 0, false, 0));
        }

        /**
         * One reporter is a complaint and contributes nothing. Several is a pattern. This is the difference
         * the term exists to express.
         */
        @Test
        void oneReporterContributesNothing() {
            assertThat(score(0)).isZero();
            assertThat(score(1)).isZero();
        }

        @Test
        void risesWithDistinctReporters() {
            assertThat(score(2)).isPositive();
            assertThat(score(5)).isGreaterThan(score(2));
        }

        /**
         * Saturates at ten, which is where the marginal reporter stops telling us anything new — and is what
         * stops a coordinated brigade from dominating the queue by volume alone. That is the whole point of
         * the term being logarithmic rather than linear.
         */
        @Test
        void saturatesSoABrigadeCannotDominateTheQueue() {
            assertThat(score(10)).isEqualTo(score(50)).isEqualTo(score(5_000));
            assertThat(score(10) - score(5)).isLessThan(score(5) - score(2));
        }
    }

    @Nested
    @DisplayName("subject history")
    class SubjectHistory {

        private final PolicyCatalogue.Policy policy = policyWithOnly("subjectHistory");

        private int score(double strikeWeight) {
            return scorer.score(ReportReason.SPAM, policy,
                    new TriageScorer.Signals(1, false, strikeWeight, 0, 0, false, 0, false, 0));
        }

        @Test
        void risesWithActiveStrikeWeight() {
            assertThat(score(0)).isZero();
            assertThat(score(1)).isPositive();
            assertThat(score(2)).isGreaterThan(score(1));
        }

        /**
         * Saturates at 4, the ladder's top. Beyond that a subject cannot become more prioritised, which is the
         * bound that keeps "more likely to have done it again" from turning into a presumption of guilt.
         */
        @Test
        void saturatesAtTheLadderTop() {
            assertThat(score(4)).isEqualTo(score(40)).isEqualTo(score(4_000));
        }

        @Test
        void treatsANegativeWeightAsNone() {
            assertThat(score(-5)).isZero();
        }
    }

    @Nested
    @DisplayName("reach")
    class Reach {

        private final PolicyCatalogue.Policy policy = policyWithOnly("contentReach");

        private int score(long impressions) {
            return scorer.score(ReportReason.SPAM, policy,
                    new TriageScorer.Signals(1, false, 0, 0, impressions, false, 0, false, 0));
        }

        /** Harm scales with audience, so reach raises priority — sublinearly. */
        @Test
        void risesWithImpressionsAndSaturates() {
            assertThat(score(0)).isZero();
            assertThat(score(100)).isPositive();
            assertThat(score(10_000)).isGreaterThanOrEqualTo(score(100));

            int lowStep = score(1_000) - score(100);
            int highStep = score(100_000_000) - score(10_000_000);
            assertThat(lowStep).isGreaterThanOrEqualTo(highStep);
        }
    }

    @Nested
    @DisplayName("the first-report default")
    class FirstReport {

        /**
         * Every unknown is zero rather than a plausible middle value.
         *
         * <p>The honest default when we know nothing: a made-up 0.5 would look like information and would move
         * the queue order on the strength of a guess. The one exception is reporter credibility, which starts
         * at neutral because a first-time reporter is neither trusted nor suspect.
         */
        @Test
        void leavesEveryUnknownAtZero() {
            TriageScorer.Signals first = TriageScorer.Signals.forFirstReport(false);

            assertThat(first.distinctReporters()).isEqualTo(1);
            assertThat(first.victimIsMinor()).isFalse();
            assertThat(first.subjectActiveStrikeWeight()).isZero();
            assertThat(first.contentImpressions()).isZero();
            assertThat(first.subjectRiskScore()).isZero();
            assertThat(first.nearDuplicateContent()).isFalse();
            assertThat(first.reporterAbuseScore()).isZero();
            assertThat(first.reporterCredibility())
                    .as("neutral, not zero: a first-time reporter is not suspect")
                    .isEqualTo(0.5);
        }

        @Test
        void recordsWhetherTheReporterIsTheTarget() {
            assertThat(TriageScorer.Signals.forFirstReport(true).reporterIsTargeted()).isTrue();
            assertThat(TriageScorer.Signals.forFirstReport(false).reporterIsTargeted()).isFalse();
        }

        /**
         * With the shipped shape of a first report, severity dominates — which is the intended behaviour and
         * the reason a first report of a serious thing is reviewed before an aged report of a trivial one.
         */
        @Test
        void isDrivenAlmostEntirelyBySeverity() {
            PolicyCatalogue.Policy realistic = policy(Map.of(
                    "severityNorm", 40,
                    "velocityNorm", 15,
                    "victimVulnerability", 15,
                    "subjectHistory", 12,
                    "reporterCredibility", 8,
                    "contentReach", 10));

            int trivial = scorer.score(ReportReason.OFF_TOPIC_OR_COMMUNITY_RULE, realistic,
                    TriageScorer.Signals.forFirstReport(false));
            int serious = scorer.score(ReportReason.VIOLENT_THREAT, realistic,
                    TriageScorer.Signals.forFirstReport(false));

            assertThat(serious).isGreaterThan(trivial);
        }
    }

    @Nested
    @DisplayName("boolean signals")
    class BooleanSignals {

        @Test
        void aMinorVictimRaisesPriority() {
            PolicyCatalogue.Policy policy = policyWithOnly("victimVulnerability");
            TriageScorer.Signals minor = new TriageScorer.Signals(1, true, 0, 0, 0, false, 0, false, 0);

            assertThat(scorer.score(ReportReason.HARASSMENT_OR_BULLYING, policy, minor))
                    .isGreaterThan(scorer.score(ReportReason.HARASSMENT_OR_BULLYING, policy, signals()));
        }

        /**
         * A report from the person being targeted outranks a bystander's, because they are the one living
         * with it.
         */
        @Test
        void beingTheTargetRaisesPriority() {
            PolicyCatalogue.Policy policy = policyWithOnly("relationshipSignal");
            TriageScorer.Signals targeted = new TriageScorer.Signals(1, false, 0, 0, 0, true, 0, false, 0);

            assertThat(scorer.score(ReportReason.HARASSMENT_OR_BULLYING, policy, targeted))
                    .isGreaterThan(scorer.score(ReportReason.HARASSMENT_OR_BULLYING, policy, signals()));
        }

        /**
         * The reporter-abuse weight is negative in the policy, and that sign must come from the policy rather
         * than from the scorer — otherwise raising the weight would make abusive reporting <em>more</em>
         * effective.
         */
        @Test
        void theAbuseSignalSubtractsWhenItsWeightIsNegative() {
            Map<String, Integer> mixed = Map.of("severityNorm", 100, "reporterAbuseSignal", -50);
            TriageScorer.Signals clean = signals();
            TriageScorer.Signals abusive = new TriageScorer.Signals(1, false, 0, 0, 0, false, 0, false, 1.0);

            assertThat(scorer.score(ReportReason.HATE_SPEECH, policy(mixed), abusive))
                    .isLessThan(scorer.score(ReportReason.HATE_SPEECH, policy(mixed), clean));
        }
    }
}
