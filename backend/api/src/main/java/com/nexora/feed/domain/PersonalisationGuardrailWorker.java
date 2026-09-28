package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.FeedExperimentStore;
import com.nexora.featureflags.api.FlagAutomation;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * Turns the personalised-ranking flag off when TREATMENT's negative feedback regresses against CONTROL.
 *
 * <h2>One evaluation</h2>
 * In one transaction, holding the guardrail row's lock (so two instances cannot both trip and double-audit):
 * <ol>
 *   <li>Read the flag through {@code featureflags.api.FlagAutomation}. Off, or absent: record that and stop.</li>
 *   <li>If the row is {@code TRIPPED} and the flag is on again, an operator restored it: re-arm, counting from the
 *       day after the trip (or today, if later), so the data that tripped it cannot immediately trip it again.</li>
 *   <li>Sum the daily aggregates for the window, clipped to the arming day, and ask {@link GuardrailDecision}.</li>
 *   <li>On {@code REGRESSION}: {@link FlagAutomation#disableAutomatically}, which writes the flag, its audit row
 *       (the system actor, rule {@value #RULE}) and invalidates the flag cache — all in this transaction — then
 *       mark the row {@code TRIPPED}, count it, and log at warn.</li>
 * </ol>
 *
 * <p>Counts still in an instance's memory (up to one flush interval) are not in the comparison. That delays a trip
 * by at most one interval and cannot cause one.
 */
@Component
@ConditionalOnProperty(name = "nexora.feed.personalisation.guardrail.enabled", havingValue = "true",
        matchIfMissing = true)
public class PersonalisationGuardrailWorker {

    private static final Logger log = LoggerFactory.getLogger(PersonalisationGuardrailWorker.class);

    /** The rule name recorded in the audit row and the logs. */
    public static final String RULE = "feed.personalisation.guardrail";

    private final FeedExperimentStore store;
    private final FlagAutomation flags;
    private final FeedPersonalisationProperties properties;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public PersonalisationGuardrailWorker(FeedExperimentStore store,
                                          FlagAutomation flags,
                                          FeedPersonalisationProperties properties,
                                          PlatformTransactionManager transactions,
                                          Clock clock,
                                          ObjectProvider<MeterRegistry> meters) {
        this.store = store;
        this.flags = flags;
        this.properties = properties;
        this.clock = clock;
        this.meters = meters;
        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    @Scheduled(fixedDelayString = "${nexora.feed.personalisation.guardrail.interval-ms:300000}",
            initialDelayString = "${nexora.feed.personalisation.guardrail.initial-delay-ms:90000}")
    public void evaluate() {
        if (!properties.enabled()) {
            return;
        }
        try {
            String outcome = transaction.execute(status -> evaluateOnce());
            count("nexora.feed.personalisation.guardrail.evaluations", outcome == null ? "none" : outcome);
        } catch (RuntimeException e) {
            // Nothing was written: the flag stays as it was and the next pass retries. Logged at error because a
            // guardrail that silently stopped evaluating is an unguarded experiment.
            log.error("Personalisation guardrail evaluation failed", e);
            count("nexora.feed.personalisation.guardrail.evaluations", "failed");
        }
    }

    /** One evaluation, inside the caller's transaction. Package-private for the test. @return the outcome name */
    String evaluateOnce() {
        String flagKey = properties.flagKey();
        Instant now = clock.instant();
        LocalDate today = LocalDate.ofInstant(now, ZoneOffset.UTC);
        FeedPersonalisationProperties.Guardrail config = properties.guardrail();

        FeedExperimentService.GuardrailState state = store.lockGuardrail(flagKey, today);
        Optional<FlagAutomation.FlagState> flag = flags.state(flagKey);
        GuardrailDecision.Arm none = GuardrailDecision.Arm.EMPTY;
        if (flag.isEmpty() || !flag.get().enabled()) {
            // The last comparison stays on the row: after a trip, that is the evidence an operator needs to see.
            String outcome = flag.isEmpty() ? "FLAG_MISSING" : "FLAG_OFF";
            store.recordIdle(flagKey, now, outcome);
            return outcome;
        }

        LocalDate armedFrom = state.armedFrom();
        if ("TRIPPED".equals(state.state())) {
            LocalDate dayAfterTrip = state.trippedAt() == null
                    ? today
                    : LocalDate.ofInstant(state.trippedAt(), ZoneOffset.UTC).plusDays(1);
            armedFrom = dayAfterTrip.isAfter(today) ? dayAfterTrip : today;
            store.rearm(flagKey, armedFrom);
            log.info("Personalisation guardrail re-armed for {}: the flag is on again; counting from {}",
                    flagKey, armedFrom);
        }

        LocalDate windowStart = today.minusDays(config.windowDays() - 1L);
        LocalDate from = armedFrom.isAfter(windowStart) ? armedFrom : windowStart;
        Map<RankingVariant, GuardrailDecision.Arm> totals = from.isAfter(today)
                ? Map.of()
                : store.totals(from, today);
        GuardrailDecision.Arm control = totals.getOrDefault(RankingVariant.CONTROL, none);
        GuardrailDecision.Arm treatment = totals.getOrDefault(RankingVariant.TREATMENT, none);
        GuardrailDecision.Result result = GuardrailDecision.evaluate(control, treatment, config);

        boolean tripped = false;
        if (result.trips()) {
            Map<String, Object> evidence = new LinkedHashMap<>();
            evidence.put("windowFrom", from.toString());
            evidence.put("windowThrough", today.toString());
            evidence.put("controlImpressions", control.impressions());
            evidence.put("controlNegative", control.negative());
            evidence.put("treatmentImpressions", treatment.impressions());
            evidence.put("treatmentNegative", treatment.negative());
            evidence.put("maxRelativeIncrease", config.maxRelativeIncrease());
            tripped = flags.disableAutomatically(flagKey, RULE, result.detail(), evidence);
            if (tripped) {
                log.warn("Personalisation guardrail TRIPPED: flag {} turned off. {}", flagKey, result.detail());
                count("nexora.feed.personalisation.guardrail.trips", "tripped");
            }
        }
        store.recordEvaluation(flagKey, now, result.outcome().name(), control, treatment, result, tripped);
        return result.outcome().name();
    }

    private void count(String metric, String outcome) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter(metric, "outcome", outcome).increment();
        }
    }
}
