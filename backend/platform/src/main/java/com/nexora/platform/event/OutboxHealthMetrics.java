package com.nexora.platform.event;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Tags;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Publishes the outbox and dead-letter gauges that the observability design already alerts on.
 *
 * <h2>These metrics were specified, queried for, and never registered</h2>
 * {@code OutboxEventRepository} carries three queries written for exactly this purpose —
 * {@code countUnpublished} ("depth gauge for {@code nexora_outbox_depth}"), {@code oldestUnpublishedCreatedAt}
 * ("the alert in {@code OBSERVABILITY.md} §7.1 fires on age") and {@code findExhausted} ("events that have
 * exhausted their retries and need an operator"). All three had no caller anywhere in the tree. So the
 * documented alerts had no series to fire on, and would have been created in the metrics backend as rules
 * matching nothing — which in Prometheus is not an error, it is a rule that is permanently green.
 *
 * <p>That is the specific failure this class exists to prevent being believed: an alert on an absent series
 * looks identical to an alert on a healthy one.
 *
 * <h2>Polled rather than gauge-callback</h2>
 * Micrometer's {@code Gauge.builder(..., supplier)} would invoke the supplier on every scrape, which means a
 * {@code COUNT(*)} against the hottest write table on whatever interval the scraper happens to use — and
 * several scrapers would multiply it. Worse, the call would run on the scrape thread with no transaction, so
 * a slow database would stall metric collection for everything else in the process.
 *
 * <p>So the queries run on a schedule this class controls, into {@link AtomicLong} holders that the gauges
 * read for free. The cost is bounded and known, and the staleness ceiling is the poll interval.
 *
 * <h2>Why age is the signal and depth is the context</h2>
 * Depth alone cannot distinguish healthy from broken: a hundred thousand rows draining in two seconds is a
 * busy platform, and three rows stuck for an hour is an incident. The age gauge is the one worth paging on.
 * Depth is what tells the responder whether they are looking at a backlog or a blockage.
 *
 * <p>{@code nexora.outbox.dead_letter.unresolved} is different again, and is the one gauge here that should
 * alert on any non-zero value. Every entry in it is a side effect the platform committed to in a transaction
 * that succeeded, and then permanently abandoned.
 */
@Component
@ConditionalOnProperty(name = "nexora.outbox.health-metrics.enabled", matchIfMissing = true)
public class OutboxHealthMetrics {

    private static final Logger log = LoggerFactory.getLogger(OutboxHealthMetrics.class);

    /**
     * Above this, the oldest-unpublished age is logged at warn on every poll.
     *
     * <p>A log line as well as a metric, because the metric requires somebody to have built the alert and the
     * log line does not. Five minutes is well beyond normal: the drain runs on a one-second delay, so an event
     * older than this is not slow, it is stuck.
     */
    private static final Duration AGE_WARN_THRESHOLD = Duration.ofMinutes(5);

    private final OutboxEventRepository outbox;
    private final DeadLetterEventRepository deadLetters;
    private final Clock clock;

    private final AtomicLong depth = new AtomicLong();
    private final AtomicLong oldestAgeSeconds = new AtomicLong();
    private final AtomicLong exhausted = new AtomicLong();
    private final AtomicLong deadLetterUnresolved = new AtomicLong();
    private final AtomicLong deadLetterOldestAgeSeconds = new AtomicLong();

    public OutboxHealthMetrics(OutboxEventRepository outbox,
                               DeadLetterEventRepository deadLetters,
                               Clock clock,
                               MeterRegistry registry) {
        this.outbox = outbox;
        this.deadLetters = deadLetters;
        this.clock = clock;

        registry.gauge("nexora.outbox.depth", Tags.empty(), depth, AtomicLong::doubleValue);
        registry.gauge("nexora.outbox.oldest.age", Tags.empty(), oldestAgeSeconds, AtomicLong::doubleValue);
        // Distinct from the dead-letter count. This counts outbox rows sitting at the attempt cap; the two
        // agree when recording works and diverge when it does not, which makes the pair a self-check on
        // DeadLetterRecorder's swallowed failures.
        registry.gauge("nexora.outbox.exhausted", Tags.empty(), exhausted, AtomicLong::doubleValue);
        registry.gauge("nexora.outbox.dead_letter.unresolved", Tags.empty(),
                deadLetterUnresolved, AtomicLong::doubleValue);
        registry.gauge("nexora.outbox.dead_letter.oldest.age", Tags.empty(),
                deadLetterOldestAgeSeconds, AtomicLong::doubleValue);
    }

    /**
     * Refreshes every gauge.
     *
     * <p>{@code readOnly} and {@code REQUIRES_NEW}: nothing here should ever be able to join, and therefore
     * affect, a caller's transaction. Thirty seconds is chosen against the alert windows rather than against
     * cost — an alert that needs five minutes of elevated age cannot be evaluated from a gauge sampled every
     * five minutes.
     */
    @Scheduled(fixedDelayString = "${nexora.outbox.health-metrics.interval-ms:30000}",
            initialDelayString = "${nexora.outbox.health-metrics.initial-delay-ms:15000}")
    @Transactional(readOnly = true, propagation = Propagation.REQUIRES_NEW)
    public void refresh() {
        try {
            Instant now = clock.instant();

            depth.set(outbox.countUnpublished());

            Instant oldest = outbox.oldestUnpublishedCreatedAt();
            long ageSeconds = oldest == null ? 0L : Math.max(0L, Duration.between(oldest, now).toSeconds());
            oldestAgeSeconds.set(ageSeconds);

            exhausted.set(outbox.findExhausted(
                    OutboxDrainWorker.MAX_ATTEMPTS,
                    org.springframework.data.domain.Limit.of(1000)).size());

            deadLetterUnresolved.set(deadLetters.countUnresolved());

            Instant oldestDeadLetter = deadLetters.oldestUnresolvedCreatedAt();
            deadLetterOldestAgeSeconds.set(oldestDeadLetter == null
                    ? 0L
                    : Math.max(0L, Duration.between(oldestDeadLetter, now).toSeconds()));

            if (ageSeconds > AGE_WARN_THRESHOLD.toSeconds()) {
                log.warn("Oldest unpublished outbox event is {}s old (depth={}, exhausted={}). "
                                + "The drain is not keeping up or is stuck. See RUNBOOKS.md RB-15.",
                        ageSeconds, depth.get(), exhausted.get());
            }
            if (deadLetterUnresolved.get() > 0) {
                log.warn("{} unresolved dead-letter event(s); oldest {}s old. Each one is a side effect "
                                + "that was owed and abandoned. See RUNBOOKS.md RB-15.",
                        deadLetterUnresolved.get(), deadLetterOldestAgeSeconds.get());
            }
        } catch (RuntimeException e) {
            // Never let the scheduler thread die: a dead scheduled method is silent, and the symptom would be
            // gauges frozen at their last value — which reads as a stable, healthy system.
            log.error("Outbox health metric refresh failed; gauges are stale", e);
        }
    }

    // ------------------------------------------------------------------ test seams

    long depthValue() {
        return depth.get();
    }

    long oldestAgeSecondsValue() {
        return oldestAgeSeconds.get();
    }

    long exhaustedValue() {
        return exhausted.get();
    }

    long deadLetterUnresolvedValue() {
        return deadLetterUnresolved.get();
    }

    long deadLetterOldestAgeSecondsValue() {
        return deadLetterOldestAgeSeconds.get();
    }
}
