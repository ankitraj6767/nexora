package com.nexora.security.domain;

import com.nexora.platform.security.NexoraPrincipal.TrustLevel;
import com.nexora.platform.security.signal.SignalType;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/**
 * Turns an account's evidence into a risk score (0..100) and a {@link TrustLevel}. Pure: no I/O, no clock.
 *
 * <h2>The formula</h2>
 * Each signal type contributes at most its configured weight, and approaches it with diminishing returns:
 * <pre>
 *   evidence(type)     = Σ over rows of  score × (1 + ln(occurrences))
 *   contribution(type) = weight(type) × (1 − e^(−evidence / saturation))
 * </pre>
 * The log keeps a row that aggregated a thousand rate-limit refusals from counting a thousand times, and the
 * exponential makes the tenth duplicate-content hit worth far less than the first. On top of the signals:
 * <ul>
 *   <li>active strikes: {@code strikeWeight × min(1, activeStrikeWeight / strikeSaturation)} — decayed, and gone
 *       when an appeal expunges them, which is why strikes are read from moderation rather than from signals;</li>
 *   <li>upheld decisions in the last 90 days: {@code upheldWeight × min(1, upheld / upheldSaturation)};</li>
 *   <li>a new account: a flat {@code newAccountPoints} until it is {@code newAccountAge} old.</li>
 * </ul>
 * The sum is clamped to 0..100 and rounded.
 *
 * <h2>The invariant the defaults keep</h2>
 * {@code LOGIN_FAILURE_BURST}, {@code SUSPICIOUS_LOGIN} and {@code ATO_SEQUENCE} are evidence that an account is
 * being <em>attacked</em>, and its owner cannot prevent them. Their weights plus the new-account points sum below
 * the {@code T0} threshold, so being targeted can never on its own demote the person being targeted. This is
 * asserted by {@code RiskScorerTest}; a deployment that raises those weights past it is making a choice that test
 * makes visible.
 *
 * <h2>Trust levels</h2>
 * {@code TR} at or above {@code thresholds.restricted}, {@code T0} at or above {@code thresholds.low}. Below that an
 * account is {@code T1}, and earns {@code T2}/{@code T3} with tenure and a near-zero score. Unknown age never earns
 * tenure.
 */
public final class RiskScorer {

    private final RiskProperties config;

    public RiskScorer(RiskProperties config) {
        this.config = config;
    }

    public Assessment assess(Input input) {
        Map<SignalType, double[]> evidence = new EnumMap<>(SignalType.class);
        for (SignalEvidence row : input.signals()) {
            if (row.type() == null) {
                continue;
            }
            double[] acc = evidence.computeIfAbsent(row.type(), t -> new double[2]);
            double occurrences = Math.max(1, row.occurrences());
            acc[0] += Math.clamp(row.score(), 0.0, 1.0) * (1 + Math.log(occurrences));
            acc[1] += occurrences;
        }

        List<Factor> factors = new ArrayList<>();
        double total = 0;
        for (Map.Entry<SignalType, double[]> entry : evidence.entrySet()) {
            double weight = config.weights().getOrDefault(entry.getKey(), 0.0);
            if (weight <= 0) {
                continue;
            }
            double points = weight * (1 - Math.exp(-entry.getValue()[0] / config.saturation()));
            total += points;
            factors.add(new Factor(entry.getKey().name(), round1(points), (long) entry.getValue()[1]));
        }

        if (input.activeStrikeWeight() > 0) {
            double points = config.strikeWeight()
                    * Math.min(1, input.activeStrikeWeight() / config.strikeSaturation());
            total += points;
            factors.add(new Factor("ACTIVE_STRIKES", round1(points), Math.round(input.activeStrikeWeight())));
        }
        if (input.upheldDecisions() > 0) {
            double points = config.upheldWeight() * Math.min(1, input.upheldDecisions() / config.upheldSaturation());
            total += points;
            factors.add(new Factor("UPHELD_DECISIONS", round1(points), input.upheldDecisions()));
        }
        if (input.accountAge() != null && input.accountAge().compareTo(config.newAccountAge()) < 0
                && config.newAccountPoints() > 0) {
            total += config.newAccountPoints();
            factors.add(new Factor("NEW_ACCOUNT", round1(config.newAccountPoints()), 1));
        }

        int score = (int) Math.round(Math.clamp(total, 0.0, 100.0));
        factors.sort(Comparator.comparingDouble(Factor::points).reversed());
        return new Assessment(score, levelFor(score, input.accountAge()), List.copyOf(factors));
    }

    /** The trust level a score and tenure earn. */
    public TrustLevel levelFor(int score, Duration accountAge) {
        RiskProperties.Thresholds t = config.thresholds();
        if (score >= t.restricted()) {
            return TrustLevel.TR;
        }
        if (score >= t.low()) {
            return TrustLevel.T0;
        }
        if (accountAge != null) {
            if (score <= t.t3MaxScore() && accountAge.compareTo(t.t3MinAge()) >= 0) {
                return TrustLevel.T3;
            }
            if (score <= t.t2MaxScore() && accountAge.compareTo(t.t2MinAge()) >= 0) {
                return TrustLevel.T2;
            }
        }
        return TrustLevel.T1;
    }

    private static double round1(double value) {
        return Math.round(value * 10.0) / 10.0;
    }

    // ------------------------------------------------------------------ types

    /**
     * @param signals            the account's signal rows inside the window
     * @param activeStrikeWeight decayed total of active strikes
     * @param upheldDecisions    non-reversed enforcement decisions in the last 90 days
     * @param accountAge         null when unknown
     */
    public record Input(List<SignalEvidence> signals, double activeStrikeWeight, int upheldDecisions,
                        Duration accountAge) {
        public Input {
            signals = signals == null ? List.of() : List.copyOf(signals);
        }
    }

    public record SignalEvidence(SignalType type, double score, int occurrences) {
    }

    /**
     * @param code     a signal type name, or ACTIVE_STRIKES / UPHELD_DECISIONS / NEW_ACCOUNT
     * @param points   what this factor added to the score
     * @param evidence the count behind it (occurrences, strike weight, decisions)
     */
    public record Factor(String code, double points, long evidence) {
    }

    public record Assessment(int score, TrustLevel trustLevel, List<Factor> factors) {
    }
}
