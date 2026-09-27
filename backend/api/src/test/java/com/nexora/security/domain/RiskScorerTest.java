package com.nexora.security.domain;

import com.nexora.platform.security.NexoraPrincipal.TrustLevel;
import com.nexora.platform.security.signal.SignalType;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class RiskScorerTest {

    private final RiskProperties defaults = RiskProperties.defaults();
    private final RiskScorer scorer = new RiskScorer(defaults);

    private static RiskScorer.SignalEvidence signal(SignalType type, double score, int occurrences) {
        return new RiskScorer.SignalEvidence(type, score, occurrences);
    }

    private RiskScorer.Assessment assess(List<RiskScorer.SignalEvidence> signals, double strikes, int upheld,
                                         Duration age) {
        return scorer.assess(new RiskScorer.Input(signals, strikes, upheld, age));
    }

    @Test
    void anAccountWithNoEvidenceScoresZeroAndIsT1() {
        RiskScorer.Assessment result = assess(List.of(), 0, 0, Duration.ofDays(10));
        assertThat(result.score()).isZero();
        assertThat(result.trustLevel()).isEqualTo(TrustLevel.T1);
        assertThat(result.factors()).isEmpty();
    }

    @Test
    void theScoreIsAlwaysWithinZeroToHundred() {
        List<RiskScorer.SignalEvidence> everything = new ArrayList<>();
        for (SignalType type : SignalType.values()) {
            everything.add(signal(type, 1.0, Integer.MAX_VALUE));
        }
        RiskScorer.Assessment result = assess(everything, 1_000, 1_000, Duration.ZERO);
        assertThat(result.score()).isBetween(0, 100);
        assertThat(result.trustLevel()).isEqualTo(TrustLevel.TR);
    }

    @Test
    void eachTypeContributesAtMostItsWeight() {
        for (Map.Entry<SignalType, Double> entry : defaults.weights().entrySet()) {
            RiskScorer.Assessment result = assess(
                    List.of(signal(entry.getKey(), 1.0, 1_000_000)), 0, 0, Duration.ofDays(365));
            assertThat((double) result.score())
                    .as("%s at saturation", entry.getKey())
                    .isLessThanOrEqualTo(Math.round(entry.getValue()));
        }
    }

    @Test
    void repeatsHaveDiminishingReturns() {
        int one = assess(List.of(signal(SignalType.DUPLICATE_CONTENT, 0.5, 1)), 0, 0, null).score();
        int ten = assess(List.of(signal(SignalType.DUPLICATE_CONTENT, 0.5, 10)), 0, 0, null).score();
        int thousand = assess(List.of(signal(SignalType.DUPLICATE_CONTENT, 0.5, 1_000)), 0, 0, null).score();
        assertThat(ten).isGreaterThan(one);
        assertThat(thousand).isGreaterThanOrEqualTo(ten);
        assertThat(thousand - ten).as("the thousandth repeat is worth little").isLessThan(ten - one + 10);
    }

    /**
     * The invariant {@code RiskScorer}'s javadoc states: being attacked must never, on its own, demote the person
     * being attacked. The owner cannot prevent these three signals.
     */
    @Test
    void signalsTheOwnerCannotCauseNeverDemoteOnTheirOwn() {
        RiskScorer.Assessment result = assess(List.of(
                signal(SignalType.LOGIN_FAILURE_BURST, 1.0, 1_000_000),
                signal(SignalType.SUSPICIOUS_LOGIN, 1.0, 1_000_000),
                signal(SignalType.ATO_SEQUENCE, 1.0, 1_000_000),
                signal(SignalType.CREDENTIAL_STUFFING, 1.0, 1_000_000),
                signal(SignalType.ACCOUNT_SECURITY_CHANGE, 1.0, 1_000_000)), 0, 0, Duration.ZERO);
        assertThat(result.score()).isLessThan(defaults.thresholds().low());
        assertThat(result.trustLevel()).isEqualTo(TrustLevel.T1);
    }

    @Test
    void upheldReportsAreScoredThroughStandingNotTheSignal() {
        RiskScorer.Assessment viaSignal = assess(List.of(signal(SignalType.REPORT_UPHELD, 1.0, 50)), 0, 0, null);
        assertThat(viaSignal.score()).isZero();
        RiskScorer.Assessment viaStanding = assess(List.of(), 4.0, 3, null);
        assertThat(viaStanding.score()).isEqualTo((int) Math.round(defaults.strikeWeight() + defaults.upheldWeight()));
        assertThat(viaStanding.factors()).extracting(RiskScorer.Factor::code)
                .containsExactly("ACTIVE_STRIKES", "UPHELD_DECISIONS");
    }

    @Test
    void aSpammerIsRestricted() {
        RiskScorer.Assessment result = assess(List.of(
                signal(SignalType.DUPLICATE_CONTENT, 0.8, 40),
                signal(SignalType.BLOCKED_LINK, 0.6, 12),
                signal(SignalType.SIGNUP_VELOCITY_DEVICE, 0.7, 1),
                signal(SignalType.RATE_LIMIT_VIOLATION, 0.4, 300)), 2.0, 1, Duration.ofDays(1));
        assertThat(result.score()).isGreaterThanOrEqualTo(defaults.thresholds().restricted());
        assertThat(result.trustLevel()).isEqualTo(TrustLevel.TR);
    }

    @Nested
    class TrustLevels {

        @Test
        void thresholdsAreInclusive() {
            RiskProperties.Thresholds t = defaults.thresholds();
            assertThat(scorer.levelFor(t.restricted(), Duration.ofDays(400))).isEqualTo(TrustLevel.TR);
            assertThat(scorer.levelFor(t.restricted() - 1, Duration.ofDays(400))).isEqualTo(TrustLevel.T0);
            assertThat(scorer.levelFor(t.low(), Duration.ofDays(400))).isEqualTo(TrustLevel.T0);
            assertThat(scorer.levelFor(t.low() - 1, Duration.ofDays(400))).isEqualTo(TrustLevel.T1);
        }

        @Test
        void tenureEarnsT2AndT3OnlyWithANearZeroScore() {
            assertThat(scorer.levelFor(0, Duration.ofDays(29))).isEqualTo(TrustLevel.T1);
            assertThat(scorer.levelFor(0, Duration.ofDays(30))).isEqualTo(TrustLevel.T2);
            assertThat(scorer.levelFor(0, Duration.ofDays(180))).isEqualTo(TrustLevel.T3);
            assertThat(scorer.levelFor(8, Duration.ofDays(400))).isEqualTo(TrustLevel.T2);
            assertThat(scorer.levelFor(11, Duration.ofDays(400))).isEqualTo(TrustLevel.T1);
        }

        @Test
        void unknownAgeNeverEarnsTenure() {
            assertThat(scorer.levelFor(0, null)).isEqualTo(TrustLevel.T1);
        }

        @Test
        void aNewAccountCarriesItsPointsUntilItAges() {
            assertThat(assess(List.of(), 0, 0, Duration.ofDays(1)).score())
                    .isEqualTo((int) Math.round(defaults.newAccountPoints()));
            assertThat(assess(List.of(), 0, 0, Duration.ofDays(8)).score()).isZero();
        }
    }

    @Test
    void configuredWeightsAreClampedToPoints() {
        RiskProperties wild = new RiskProperties(null, 0,
                Map.of(SignalType.DUPLICATE_CONTENT, 5_000.0, SignalType.FOLLOW_CHURN, -40.0),
                0, 0, 0, 0, 0, null, null, null, null);
        assertThat(wild.weights().get(SignalType.DUPLICATE_CONTENT)).isEqualTo(100.0);
        assertThat(wild.weights().get(SignalType.FOLLOW_CHURN)).isZero();
        assertThat(wild.weights().get(SignalType.BLOCKED_LINK)).as("unset keys keep the default").isEqualTo(25.0);
    }
}
