package com.nexora.feed.domain;

import java.util.Locale;

/**
 * The counter-metric comparison the personalisation guardrail acts on. Pure: numbers in, verdict out.
 *
 * <h2>The rule</h2>
 * Negative feedback per impression — {@code (hide post + hide author + not interested) / impressions} — for
 * TREATMENT against CONTROL over the same window. It trips when <b>all</b> of:
 * <ul>
 *   <li>both variants have at least {@code minImpressions} impressions (below that a rate is noise);</li>
 *   <li>TREATMENT has at least {@code minNegativeEvents} negative events (so three taps against a control rate of
 *       zero cannot end an experiment);</li>
 *   <li>TREATMENT's rate exceeds CONTROL's by more than {@code maxRelativeIncrease}, relatively
 *       ({@code treatment > control × (1 + threshold)}). With a control rate of exactly zero any treatment rate
 *       above zero is an unbounded relative increase and trips, once the two floors above are met.</li>
 * </ul>
 *
 * <p>Deliberately not a significance test. A guardrail's job is to stop harm quickly and cheaply; a false trip
 * costs an experiment a restart, and a missed regression costs users a worse feed. The two floors are the noise
 * control, and they are configuration, so a deployment that wants a stricter bar sets larger ones.
 */
public final class GuardrailDecision {

    private GuardrailDecision() {
    }

    public enum Outcome {
        /** One variant is below a sample floor: nothing is concluded. */
        INSUFFICIENT_DATA,
        /** Compared, and TREATMENT is within the threshold (or better). */
        WITHIN_THRESHOLD,
        /** Compared, and TREATMENT regressed past the threshold: turn the flag off. */
        REGRESSION
    }

    /** One variant's counts over the window. */
    public record Arm(long impressions, long negative) {
        public Arm {
            impressions = Math.max(0, impressions);
            negative = Math.max(0, negative);
        }

        public static final Arm EMPTY = new Arm(0, 0);

        /** Negative events per impression; 0 with no impressions. */
        public double rate() {
            return impressions == 0 ? 0 : (double) negative / impressions;
        }
    }

    /**
     * @param relativeIncrease {@code treatmentRate / controlRate - 1}; positive infinity when control is zero and
     *                         treatment is not; null when not compared
     */
    public record Result(Outcome outcome, double controlRate, double treatmentRate, Double relativeIncrease,
                         String detail) {

        public boolean trips() {
            return outcome == Outcome.REGRESSION;
        }
    }

    public static Result evaluate(Arm control, Arm treatment, FeedPersonalisationProperties.Guardrail config) {
        control = control == null ? Arm.EMPTY : control;
        treatment = treatment == null ? Arm.EMPTY : treatment;
        double controlRate = control.rate();
        double treatmentRate = treatment.rate();

        if (control.impressions() < config.minImpressions() || treatment.impressions() < config.minImpressions()) {
            return new Result(Outcome.INSUFFICIENT_DATA, controlRate, treatmentRate, null,
                    "need %d impressions per variant; control %d, treatment %d".formatted(
                            config.minImpressions(), control.impressions(), treatment.impressions()));
        }

        Double relative = controlRate == 0
                ? (treatmentRate == 0 ? 0.0 : Double.POSITIVE_INFINITY)
                : treatmentRate / controlRate - 1;

        if (treatment.negative() < config.minNegativeEvents()) {
            return new Result(Outcome.WITHIN_THRESHOLD, controlRate, treatmentRate, relative,
                    "treatment has %d negative events, below the %d needed to trip".formatted(
                            treatment.negative(), config.minNegativeEvents()));
        }

        boolean regressed = treatmentRate > controlRate * (1 + config.maxRelativeIncrease());
        String detail = String.format(Locale.ROOT,
                "negative/impression control %.5f (%d/%d), treatment %.5f (%d/%d), %s vs threshold +%.0f%%",
                controlRate, control.negative(), control.impressions(),
                treatmentRate, treatment.negative(), treatment.impressions(),
                relative.isInfinite() ? "+inf" : String.format(Locale.ROOT, "%+.1f%%", relative * 100),
                config.maxRelativeIncrease() * 100);
        return new Result(regressed ? Outcome.REGRESSION : Outcome.WITHIN_THRESHOLD,
                controlRate, treatmentRate, relative, detail);
    }
}
