package com.nexora.security.domain;

import com.nexora.platform.security.signal.SignalType;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;
import java.util.EnumMap;
import java.util.Map;

/**
 * {@code nexora.risk.*}: the account risk scorer's weights and thresholds, and the signal sink's detectors.
 *
 * <p>Every number here is a <b>policy</b> choice, which is why it is configuration rather than a constant: trust and
 * safety need to be able to move a threshold after looking at a week of real data without a release. The defaults
 * are deliberately conservative — see {@link RiskScorer} for the one invariant they must keep.
 *
 * @param window           how far back signals count towards a score
 * @param saturation       per-type evidence at which a type contributes ~63% of its weight ({@code 1 - 1/e})
 * @param weights          points (0..100) each signal type can contribute at most. A type with no entry scores 0
 * @param strikeWeight     points active strikes can contribute at most
 * @param strikeSaturation active strike weight at which {@code strikeWeight} is fully spent
 * @param upheldWeight     points upheld moderation decisions (last 90 days, not reversed) can contribute at most
 * @param upheldSaturation upheld decisions at which {@code upheldWeight} is fully spent
 * @param newAccountPoints points added while an account is younger than {@code newAccountAge}
 * @param newAccountAge    see above
 * @param thresholds       score → trust level cut points
 * @param recompute        the worker's cadence
 * @param signals          sink and detector tuning
 */
@ConfigurationProperties(prefix = "nexora.risk")
public record RiskProperties(
        Duration window,
        double saturation,
        Map<SignalType, Double> weights,
        double strikeWeight,
        double strikeSaturation,
        double upheldWeight,
        double upheldSaturation,
        double newAccountPoints,
        Duration newAccountAge,
        Thresholds thresholds,
        Recompute recompute,
        Signals signals) {

    public RiskProperties {
        window = window == null ? Duration.ofDays(30) : window;
        saturation = saturation <= 0 ? 2.0 : saturation;
        Map<SignalType, Double> merged = new EnumMap<>(SignalType.class);
        merged.putAll(defaultWeights());
        if (weights != null) {
            weights.forEach((type, weight) -> merged.put(type, clampPoints(weight)));
        }
        weights = Map.copyOf(merged);
        strikeWeight = clampPoints(strikeWeight);
        strikeSaturation = strikeSaturation <= 0 ? 4.0 : strikeSaturation;
        upheldWeight = clampPoints(upheldWeight);
        upheldSaturation = upheldSaturation <= 0 ? 3.0 : upheldSaturation;
        newAccountPoints = clampPoints(newAccountPoints);
        newAccountAge = newAccountAge == null ? Duration.ofDays(7) : newAccountAge;
        thresholds = thresholds == null ? Thresholds.DEFAULT : thresholds;
        recompute = recompute == null ? Recompute.DEFAULT : recompute;
        signals = signals == null ? Signals.DEFAULT : signals;
    }

    /** The shipped defaults, used for every key the deployment does not set. */
    public static Map<SignalType, Double> defaultWeights() {
        Map<SignalType, Double> weights = new EnumMap<>(SignalType.class);
        weights.put(SignalType.REGISTRATION_CLUSTER, 15.0);
        weights.put(SignalType.SIGNUP_VELOCITY_DEVICE, 20.0);
        // Evidence the account is being attacked, not that it is an attacker. Low on purpose: see RiskScorer.
        weights.put(SignalType.LOGIN_FAILURE_BURST, 5.0);
        weights.put(SignalType.SUSPICIOUS_LOGIN, 10.0);
        weights.put(SignalType.ATO_SEQUENCE, 10.0);
        weights.put(SignalType.RATE_LIMIT_VIOLATION, 15.0);
        weights.put(SignalType.FOLLOW_CHURN, 15.0);
        weights.put(SignalType.DUPLICATE_CONTENT, 25.0);
        weights.put(SignalType.SUSPICIOUS_LINK, 15.0);
        weights.put(SignalType.BLOCKED_LINK, 25.0);
        // Scored through strikes/upheld decisions, which appeals can reverse; the signal row is for review.
        weights.put(SignalType.REPORT_UPHELD, 0.0);
        // The subject is an address, never an account.
        weights.put(SignalType.CREDENTIAL_STUFFING, 0.0);
        weights.put(SignalType.ACCOUNT_SECURITY_CHANGE, 0.0);
        return weights;
    }

    /** A properties object with every default, for tests and for a deployment that configures nothing. */
    public static RiskProperties defaults() {
        return new RiskProperties(null, 0, null, 35, 0, 20, 0, 5, null, null, null, null);
    }

    private static double clampPoints(Double points) {
        if (points == null || points.isNaN()) {
            return 0;
        }
        return Math.clamp(points, 0.0, 100.0);
    }

    /**
     * @param restricted score at or above which an account is {@code TR}
     * @param low        score at or above which an account is {@code T0}
     * @param t2MaxScore highest score that still allows {@code T2}
     * @param t2MinAge   account age {@code T2} requires
     * @param t3MaxScore highest score that still allows {@code T3}
     * @param t3MinAge   account age {@code T3} requires
     */
    public record Thresholds(int restricted, int low, int t2MaxScore, Duration t2MinAge, int t3MaxScore,
                             Duration t3MinAge) {
        public static final Thresholds DEFAULT =
                new Thresholds(80, 50, 10, Duration.ofDays(30), 5, Duration.ofDays(180));

        public Thresholds {
            restricted = restricted <= 0 ? 80 : Math.min(restricted, 100);
            low = low <= 0 ? 50 : Math.min(low, restricted);
            t2MaxScore = Math.clamp(t2MaxScore, 0, low);
            t3MaxScore = Math.clamp(t3MaxScore, 0, t2MaxScore);
            t2MinAge = t2MinAge == null ? Duration.ofDays(30) : t2MinAge;
            t3MinAge = t3MinAge == null ? Duration.ofDays(180) : t3MinAge;
        }
    }

    /**
     * @param interval   how often the worker drains stale rows
     * @param refreshAge an assessment older than this is recomputed even without new events (decay)
     * @param batchSize  rows per pass
     */
    public record Recompute(Duration interval, Duration refreshAge, int batchSize) {
        public static final Recompute DEFAULT = new Recompute(Duration.ofSeconds(15), Duration.ofHours(24), 200);

        public Recompute {
            interval = interval == null ? Duration.ofSeconds(15) : interval;
            refreshAge = refreshAge == null ? Duration.ofHours(24) : refreshAge;
            batchSize = batchSize <= 0 ? 200 : Math.min(batchSize, 2_000);
        }
    }

    /**
     * @param bufferMax             signals held in memory between flushes; beyond it new ones are dropped and counted
     * @param retention             how long a signal row lives
     * @param rateLimitSampleRate   fraction (0..1) of rate-limit refusals that reach the sink at all. The first
     *                              refusal per bucket-hour always does, so a sample never hides a new offender
     * @param loginFailureBurst     password failures against one account inside {@code loginFailureWindow} that
     *                              make a burst
     * @param loginFailureWindow    see above
     * @param stuffingAccounts      distinct accounts failing from one address inside {@code stuffingWindow} that
     *                              make credential stuffing
     * @param stuffingWindow        see above
     * @param signupClusterSize     accounts from one /24 (or /48) inside {@code signupClusterWindow} that make a
     *                              cluster; the same count from one device id or fingerprint makes device velocity
     * @param signupClusterWindow   see above
     * @param atoWindow             new device + credential change + contact change inside this window is an ATO sequence
     */
    public record Signals(int bufferMax, Duration retention, double rateLimitSampleRate, int loginFailureBurst,
                          Duration loginFailureWindow, int stuffingAccounts, Duration stuffingWindow,
                          int signupClusterSize, Duration signupClusterWindow, Duration atoWindow) {
        public static final Signals DEFAULT = new Signals(5_000, Duration.ofDays(180), 1.0, 5,
                Duration.ofMinutes(15), 5, Duration.ofHours(1), 3, Duration.ofHours(24), Duration.ofHours(24));

        public Signals {
            bufferMax = bufferMax <= 0 ? 5_000 : Math.min(bufferMax, 100_000);
            retention = retention == null ? Duration.ofDays(180) : retention;
            rateLimitSampleRate = Double.isNaN(rateLimitSampleRate) ? 1.0 : Math.clamp(rateLimitSampleRate, 0.0, 1.0);
            loginFailureBurst = loginFailureBurst <= 1 ? 5 : loginFailureBurst;
            loginFailureWindow = loginFailureWindow == null ? Duration.ofMinutes(15) : loginFailureWindow;
            stuffingAccounts = stuffingAccounts <= 1 ? 5 : stuffingAccounts;
            stuffingWindow = stuffingWindow == null ? Duration.ofHours(1) : stuffingWindow;
            signupClusterSize = signupClusterSize <= 1 ? 3 : signupClusterSize;
            signupClusterWindow = signupClusterWindow == null ? Duration.ofHours(24) : signupClusterWindow;
            atoWindow = atoWindow == null ? Duration.ofHours(24) : atoWindow;
        }
    }
}
