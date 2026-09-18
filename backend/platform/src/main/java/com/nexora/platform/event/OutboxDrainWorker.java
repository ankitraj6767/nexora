package com.nexora.platform.event;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Drains the transactional outbox and dispatches each event to the handlers that asked for it.
 *
 * <p>Until this existed the outbox was an append-only table nobody read: {@code DomainEventPublisher} wrote
 * rows correctly and no event was ever delivered. That is a worse failure than having no outbox, because the
 * writes look like working asynchrony — the row is there, the transaction committed, and the effect simply
 * never happens.
 *
 * <h2>Why polling rather than a listener</h2>
 * A poll is what makes the outbox correct. The point of the pattern is that the event survives a crash
 * between commit and delivery, and a process-local listener does not survive that: the transaction commits,
 * the JVM dies, and the notification is gone with no record that it was owed. Polling a committed row is
 * recoverable by construction, and it is the same mechanism that will read the row when a Kafka producer
 * replaces the direct dispatch at Phase 7 ({@code adr/0008}).
 *
 * <h2>Claiming</h2>
 * {@code claimUnpublished} takes {@code PESSIMISTIC_WRITE} with {@code SKIP_LOCKED}, so several instances
 * drain disjoint batches without blocking each other. The claim is held for the length of one batch
 * transaction, which is why the batch is small: a large batch holds locks long enough that a second instance
 * finds nothing to do and the throughput gain from running two is lost.
 *
 * <h2>Delivery is at-least-once, deliberately</h2>
 * Each handler runs in its <b>own</b> transaction, and the row is marked published in the batch transaction
 * afterwards. If the process dies in between, the handler runs again. The alternative — one transaction
 * spanning handler and marker — sounds better and is worse: a failing handler would roll back the attempt
 * counter, so a permanently-broken event would be retried forever at full rate with no record of its
 * attempts. That exact mistake made the auth attempt counters inert
 * ({@code AttemptLedger} exists because of it).
 *
 * <p>So handlers must be idempotent. {@link DomainEventHandler} says so at length.
 */
@Component
@ConditionalOnProperty(name = "nexora.outbox.drain.enabled", matchIfMissing = true)
public class OutboxDrainWorker {

    private static final Logger log = LoggerFactory.getLogger(OutboxDrainWorker.class);

    /**
     * After this many failures an event stops being retried and waits for an operator.
     *
     * <p>Bounded because an event that has failed five times is not going to succeed on the sixth for any
     * reason a retry can fix, and an unbounded retry loop on a poison payload is an outage that presents as
     * a healthy worker with high CPU.
     */
    static final int MAX_ATTEMPTS = 5;

    /** Small on purpose; see the claiming note in the class comment. */
    private static final int BATCH_SIZE = 100;

    private final OutboxEventRepository outbox;
    private final ObjectMapper objectMapper;
    /**
     * Wraps one claim-and-dispatch batch.
     *
     * <p>An explicit template rather than {@code @Transactional} on {@code drainBatch}. The scheduler calls
     * {@code drain}, {@code drain} calls {@code drainBatch} on {@code this}, and a self-invocation never passes
     * through the Spring proxy — so the annotation was silently inert and the claim query ran with no
     * transaction at all. It failed loudly here only because {@code claimUnpublished} takes a pessimistic lock;
     * a plain read would have worked in development and quietly lost its lock guarantee in production, letting
     * two workers deliver the same event.
     */
    private final TransactionTemplate batchTransaction;
    private final TransactionTemplate handlerTransaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;
    /**
     * Turns an exhausted event into an operator-visible artefact.
     *
     * <p>Before this existed, crossing {@link #MAX_ATTEMPTS} made an event <b>silent</b>: the claim predicate
     * is {@code attempts < maxAttempts}, so the worker stopped reclaiming the row and therefore stopped
     * logging about it. The last trace of a permanently-broken handler was a {@code WARN} that had scrolled
     * away, and the row sat unpublished forever.
     */
    private final DeadLetterRecorder deadLetters;

    /** Handlers indexed by the event types they declared, resolved once at construction. */
    private final Map<String, List<DomainEventHandler>> byEventType;

    public OutboxDrainWorker(OutboxEventRepository outbox,
                             ObjectMapper objectMapper,
                             org.springframework.transaction.PlatformTransactionManager transactions,
                             Clock clock,
                             ObjectProvider<MeterRegistry> meters,
                             DeadLetterRecorder deadLetters,
                             List<DomainEventHandler> handlers) {
        this.outbox = outbox;
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.meters = meters;
        this.deadLetters = deadLetters;

        this.batchTransaction = new TransactionTemplate(transactions);
        this.batchTransaction.setPropagationBehavior(
                org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);

        this.handlerTransaction = new TransactionTemplate(transactions);
        this.handlerTransaction.setPropagationBehavior(
                org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);

        Map<String, List<DomainEventHandler>> index = new HashMap<>();
        for (DomainEventHandler handler : handlers) {
            for (String type : handler.handles()) {
                index.computeIfAbsent(type, k -> new ArrayList<>()).add(handler);
            }
        }
        this.byEventType = Map.copyOf(index);

        log.info("Outbox drain worker registered {} handler(s) covering {} event type(s): {}",
                handlers.size(), byEventType.size(), byEventType.keySet());
    }

    /**
     * One drain pass.
     *
     * <p>{@code fixedDelay} rather than {@code fixedRate}: a pass that takes longer than the interval must
     * not have the next one start on top of it. With {@code fixedRate} a slow batch produces overlapping
     * passes that contend for the same rows and make the backlog worse.
     */
    @Scheduled(fixedDelayString = "${nexora.outbox.drain.interval-ms:1000}",
            initialDelayString = "${nexora.outbox.drain.initial-delay-ms:5000}")
    public void drain() {
        try {
            int handled = drainBatch();
            // Keep draining while batches come back full, so a backlog clears at the speed the database
            // allows rather than at one batch per tick.
            int passes = 1;
            while (handled == BATCH_SIZE && passes < 10) {
                handled = drainBatch();
                passes++;
            }
        } catch (RuntimeException e) {
            // Never let the scheduler's thread die. A dead scheduled method is silent, and the symptom
            // would be "notifications stopped" days later.
            log.error("Outbox drain pass failed", e);
        }
    }

    /**
     * Claims and processes one batch inside one transaction.
     *
     * @return how many rows were claimed, so the caller can tell a full batch from a drained queue
     */
    private int drainBatch() {
        Integer claimed = batchTransaction.execute(status -> {
            List<OutboxEvent> batch = outbox.claimUnpublished(MAX_ATTEMPTS, Limit.of(BATCH_SIZE));
            if (batch.isEmpty()) {
                return 0;
            }
            for (OutboxEvent event : batch) {
                dispatch(event);
            }
            // Entities are managed inside this transaction, so markPublished/markFailed flush on commit.
            return batch.size();
        });
        return claimed == null ? 0 : claimed;
    }

    private void dispatch(OutboxEvent event) {
        List<DomainEventHandler> handlers = byEventType.get(event.getEventType());

        if (handlers == null || handlers.isEmpty()) {
            // Not an error. An event with no consumer yet is the normal state during a build-out, and
            // marking it published keeps the queue from filling with rows nothing will ever want. The
            // event is still in the table for anyone replaying history.
            event.markPublished(clock.instant());
            log.debug("No handler for {} (eventId={}); marked published",
                    event.getEventType(), event.getId());
            return;
        }

        JsonNode payload;
        try {
            payload = objectMapper.readTree(event.getPayload());
        } catch (Exception e) {
            // A payload that will not parse will never parse. Burning it straight to the exhausted set is
            // more honest than five retries that cannot possibly differ.
            String error = "unparseable payload: " + summarise(e);
            event.markFailed(error);
            failUntilExhausted(event);
            log.error("Outbox event {} has an unparseable payload; will not be retried", event.getId(), e);
            // consumerName is null: this event never reached a handler, so there is no consumer to blame and
            // the fix is at the producer. Recording it is the only reason anybody will ever find out.
            deadLetters.record(event, null, error);
            return;
        }

        for (DomainEventHandler handler : handlers) {
            try {
                handlerTransaction.executeWithoutResult(status -> handler.handle(event, payload));
                count("nexora.outbox.handled", handler.handlerName(), event.getEventType());
            } catch (RuntimeException e) {
                String error = ("%s: %s").formatted(handler.handlerName(), summarise(e));
                event.markFailed(error);
                count("nexora.outbox.failed", handler.handlerName(), event.getEventType());
                log.warn("Handler {} failed for {} (eventId={}, attempt {}): {}",
                        handler.handlerName(), event.getEventType(), event.getId(),
                        event.getAttempts(), summarise(e));
                if (event.isExhausted(MAX_ATTEMPTS)) {
                    // The attempt that crossed the cap is the last one anybody will hear about, because the
                    // claim predicate will not return this row again. Recorded here rather than by a sweeper
                    // so that the handler name — which a sweeper reading the table could not know — is kept.
                    deadLetters.record(event, handler.handlerName(), error);
                }
                // Leave the row unpublished. One failing handler must not let the others' work be
                // re-run against a published row, so the whole event retries and every handler for it
                // has to be idempotent — which is the documented contract.
                return;
            }
        }

        event.markPublished(clock.instant());
    }

    /**
     * Drives a permanently-bad event to the exhausted set immediately.
     *
     * <p>Without this an unparseable payload would sit at one attempt and be reclaimed every tick until it
     * happened to reach the cap, which wastes a batch slot on every pass.
     */
    private void failUntilExhausted(OutboxEvent event) {
        while (event.getAttempts() < MAX_ATTEMPTS) {
            event.markFailed("unparseable payload");
        }
    }

    private void count(String metric, String handler, String eventType) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter(metric, "handler", handler, "eventType", eventType).increment();
        }
    }

    private static String summarise(Throwable t) {
        String message = t.getMessage();
        String text = t.getClass().getSimpleName() + (message == null ? "" : ": " + message);
        return text.length() > 400 ? text.substring(0, 400) : text;
    }
}
