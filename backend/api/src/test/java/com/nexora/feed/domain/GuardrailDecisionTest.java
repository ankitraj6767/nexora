package com.nexora.feed.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;

import static org.assertj.core.api.Assertions.assertThat;

/** The guardrail's decision, as a function: sample floors first, then a relative threshold on the rate. */
class GuardrailDecisionTest {

    /** 1000 impressions per arm, 10 negative events, +20%. */
    private static final FeedPersonalisationProperties.Guardrail CONFIG =
            new FeedPersonalisationProperties.Guardrail(true, Duration.ofDays(3), 1_000, 0.2, 10);

    private static GuardrailDecision.Result decide(long ci, long cn, long ti, long tn) {
        return GuardrailDecision.evaluate(new GuardrailDecision.Arm(ci, cn), new GuardrailDecision.Arm(ti, tn), CONFIG);
    }

    @Test
    @DisplayName("below the impression floor in either arm, nothing is concluded however bad it looks")
    void insufficientData() {
        assertThat(decide(999, 1, 5_000, 4_000).outcome()).isEqualTo(GuardrailDecision.Outcome.INSUFFICIENT_DATA);
        assertThat(decide(5_000, 1, 999, 900).outcome()).isEqualTo(GuardrailDecision.Outcome.INSUFFICIENT_DATA);
        assertThat(decide(0, 0, 0, 0).trips()).isFalse();
    }

    @Test
    @DisplayName("a regression past the threshold trips")
    void regressionTrips() {
        // control 1.0%, treatment 1.3%: +30% > +20%
        GuardrailDecision.Result result = decide(10_000, 100, 10_000, 130);
        assertThat(result.outcome()).isEqualTo(GuardrailDecision.Outcome.REGRESSION);
        assertThat(result.relativeIncrease()).isCloseTo(0.3, org.assertj.core.api.Assertions.within(1e-9));
        assertThat(result.detail()).contains("+30.0%");
    }

    @Test
    @DisplayName("at or under the threshold, and any improvement, does not trip")
    void withinThreshold() {
        // exactly +20% is not "more than" 20%
        assertThat(decide(10_000, 100, 10_000, 120).outcome()).isEqualTo(GuardrailDecision.Outcome.WITHIN_THRESHOLD);
        assertThat(decide(10_000, 100, 10_000, 119).trips()).isFalse();
        assertThat(decide(10_000, 100, 10_000, 50).trips()).isFalse();
    }

    @Test
    @DisplayName("rates, not counts: a bigger treatment arm with proportionally more events does not trip")
    void comparesRates() {
        assertThat(decide(10_000, 100, 40_000, 440).trips()).isFalse();   // 1.0% vs 1.1%
        assertThat(decide(10_000, 100, 40_000, 520).trips()).isTrue();    // 1.0% vs 1.3%
    }

    @Test
    @DisplayName("a handful of events cannot trip it, even against a zero control rate")
    void minimumNegativeEvents() {
        GuardrailDecision.Result few = decide(10_000, 0, 10_000, 9);
        assertThat(few.outcome()).isEqualTo(GuardrailDecision.Outcome.WITHIN_THRESHOLD);
        assertThat(few.detail()).contains("below the 10 needed");

        GuardrailDecision.Result enough = decide(10_000, 0, 10_000, 10);
        assertThat(enough.outcome()).isEqualTo(GuardrailDecision.Outcome.REGRESSION);
        assertThat(enough.relativeIncrease()).isInfinite();
        assertThat(enough.detail()).contains("+inf");
    }

    @Test
    @DisplayName("both rates zero is within threshold")
    void bothZero() {
        GuardrailDecision.Result result = GuardrailDecision.evaluate(new GuardrailDecision.Arm(5_000, 0),
                new GuardrailDecision.Arm(5_000, 0),
                new FeedPersonalisationProperties.Guardrail(true, null, 1_000, 0.2, 1));
        assertThat(result.outcome()).isEqualTo(GuardrailDecision.Outcome.WITHIN_THRESHOLD);
        assertThat(result.relativeIncrease()).isZero();
    }

    @Test
    @DisplayName("configuration defaults are sane when unset")
    void defaults() {
        FeedPersonalisationProperties.Guardrail config = new FeedPersonalisationProperties.Guardrail(true, null, 0, 0, 0);
        assertThat(config.windowDays()).isEqualTo(3);
        assertThat(config.minImpressions()).isEqualTo(5_000);
        assertThat(config.maxRelativeIncrease()).isEqualTo(0.2);
        assertThat(config.minNegativeEvents()).isEqualTo(20);
        assertThat(new FeedPersonalisationProperties.Guardrail(true, Duration.ofDays(90), 1, 1, 1).windowDays())
                .isEqualTo(28);
    }
}
