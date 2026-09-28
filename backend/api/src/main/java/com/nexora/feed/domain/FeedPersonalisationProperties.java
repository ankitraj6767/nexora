package com.nexora.feed.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * The personalised-ranking experiment: {@code nexora.feed.personalisation.*}.
 *
 * @param enabled   master switch for the whole experiment machinery. Off: every home page ranks with the control
 *                  weights, no variant is evaluated and nothing is recorded — the flag is not even read.
 *                  {@code NEXORA_FEED_PERSONALISATION_ENABLED}
 * @param flagKey   the {@code featureflags} key whose per-account bucketing selects TREATMENT. Seeded by V1046 as an
 *                  {@code EXPERIMENT} flag, off. {@code NEXORA_FEED_PERSONALISATION_FLAG}
 * @param treatment the weight overrides TREATMENT ranks with; every other weight is the shipped control set
 * @param guardrail the counter-metric check that turns the flag off on a regression
 *
 * <p>Scheduling keys read directly by {@code @Scheduled}: {@code flush-interval-ms} (in-memory per-variant counts to
 * {@code feed_experiment_daily}, default 30s) and {@code guardrail.interval-ms} (default 5 minutes).
 */
@ConfigurationProperties(prefix = "nexora.feed.personalisation")
public record FeedPersonalisationProperties(boolean enabled, String flagKey, Treatment treatment,
                                            Guardrail guardrail) {

    public static final String DEFAULT_FLAG = "feed.personalised-ranking";

    public FeedPersonalisationProperties {
        flagKey = flagKey == null || flagKey.isBlank() ? DEFAULT_FLAG : flagKey.strip();
        treatment = treatment == null ? new Treatment(0, 0, 0) : treatment;
        guardrail = guardrail == null ? new Guardrail(true, null, 0, 0, 0) : guardrail;
    }

    /** Everything at its default, experiment off. For tests and for a context with no configuration. */
    public static FeedPersonalisationProperties defaults() {
        return new FeedPersonalisationProperties(false, null, null, null);
    }

    /**
     * TREATMENT's weights: the two personalised terms {@code FeedRanker} already computes, boosted.
     *
     * @param version              reported as {@code rankingVersion} on TREATMENT pages, so a metric shift is
     *                             attributable. Must differ from the control {@code nexora.feed.weights.version};
     *                             when it does not, {@code FeedRanker} offsets it by 1000
     * @param relationshipStrength replaces the control weight (shipped 1.2)
     * @param userInterest         replaces the control weight (shipped 0.7)
     */
    public record Treatment(int version, double relationshipStrength, double userInterest) {
        public Treatment {
            version = version <= 0 ? 2 : version;
            relationshipStrength = relationshipStrength <= 0 || !Double.isFinite(relationshipStrength)
                    ? 1.6 : Math.min(relationshipStrength, 5.0);
            userInterest = userInterest <= 0 || !Double.isFinite(userInterest)
                    ? 1.4 : Math.min(userInterest, 5.0);
        }
    }

    /**
     * @param enabled             whether {@code PersonalisationGuardrailWorker} evaluates at all.
     *                            {@code NEXORA_FEED_PERSONALISATION_GUARDRAIL_ENABLED}
     * @param window              how many days of aggregates (including today, UTC) one comparison reads.
     *                            {@code NEXORA_FEED_PERSONALISATION_GUARDRAIL_WINDOW}
     * @param minImpressions      impressions each variant needs in the window before a comparison may trip.
     *                            {@code NEXORA_FEED_PERSONALISATION_GUARDRAIL_MIN_IMPRESSIONS}
     * @param maxRelativeIncrease how far TREATMENT's negative-feedback rate may exceed CONTROL's, relatively: 0.2
     *                            trips at more than 20% worse. {@code NEXORA_FEED_PERSONALISATION_GUARDRAIL_THRESHOLD}
     * @param minNegativeEvents   negative events TREATMENT needs in the window before it may trip, so a handful of
     *                            taps against a near-zero control rate cannot end the experiment
     */
    public record Guardrail(boolean enabled, Duration window, long minImpressions, double maxRelativeIncrease,
                            long minNegativeEvents) {
        public Guardrail {
            window = window == null || window.toDays() < 1 ? Duration.ofDays(3) : window;
            if (window.toDays() > 28) {
                window = Duration.ofDays(28);
            }
            minImpressions = minImpressions <= 0 ? 5_000 : minImpressions;
            maxRelativeIncrease = maxRelativeIncrease <= 0 || !Double.isFinite(maxRelativeIncrease)
                    ? 0.2 : maxRelativeIncrease;
            minNegativeEvents = minNegativeEvents <= 0 ? 20 : minNegativeEvents;
        }

        /** Whole days in the window, at least one. */
        public int windowDays() {
            return (int) Math.max(1, window.toDays());
        }
    }
}
