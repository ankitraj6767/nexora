package com.nexora.platform.event;

import com.nexora.platform.id.Uuid7;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Component;

import java.time.Clock;

/**
 * Moves an exhausted outbox event into the dead-letter table.
 *
 * <h2>Why this is a separate collaborator rather than four lines in the worker</h2>
 * Two reasons, and the second is the one that matters. It is called from two places in
 * {@link OutboxDrainWorker} — the unparseable-payload path and the handler-failure path — which have
 * genuinely different causes and different {@code consumerName} values, and inlining would duplicate the
 * idempotency check. And it is the only place that turns a transport failure into an operator-visible
 * artefact, which makes it worth being able to test on its own.
 *
 * <h2>Recording must never fail the batch</h2>
 * This runs inside the drain worker's batch transaction, alongside the {@code attempts} increment that is the
 * thing actually protecting the queue from spinning on a poison event. If a dead-letter insert threw and
 * rolled that transaction back, the attempt counter would roll back with it — and the event would be
 * reclaimed on the next tick, fail again, and try to dead-letter again, forever. A retry loop caused by the
 * mechanism meant to end retry loops.
 *
 * <p>So every failure here is caught and logged. The consequence of swallowing one is a missing work-queue
 * entry, which is bad; the consequence of propagating one is an infinite loop at full rate, which is an
 * outage. The counter increment is the load-bearing part and it must survive.
 */
@Component
public class DeadLetterRecorder {

    private static final Logger log = LoggerFactory.getLogger(DeadLetterRecorder.class);

    private final DeadLetterEventRepository deadLetters;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public DeadLetterRecorder(DeadLetterEventRepository deadLetters,
                              Clock clock,
                              ObjectProvider<MeterRegistry> meters) {
        this.deadLetters = deadLetters;
        this.clock = clock;
        this.meters = meters;
    }

    /**
     * Records an exhausted event, once.
     *
     * @param consumerName the handler that gave up, or null when the event never reached one
     * @return true when a new entry was written; false when one already existed or the write failed
     */
    public boolean record(OutboxEvent event, String consumerName, String error) {
        try {
            if (deadLetters.existsByOriginalEventIdAndConsumerName(event.getId(), consumerName)) {
                if (deadLetters.reopenResolved(event.getId(), consumerName, error, event.getAttempts()) > 0) {
                    log.error("Event {} ({}) failed again after it was resolved or replayed; dead letter reopened "
                            + "(consumer={}). See RUNBOOKS.md RB-15.", event.getId(), event.getEventType(),
                            consumerName);
                    return true;
                }
                // Normal, not exceptional: a crash between this insert and the batch commit brings the same
                // event back here. Debug rather than warn, because warning on an expected retry teaches
                // people that warnings are noise.
                log.debug("Dead letter already recorded for event {} / consumer {}",
                        event.getId(), consumerName);
                return false;
            }

            deadLetters.save(new DeadLetterEvent(
                    Uuid7.generate(),
                    event.getId(),
                    consumerName,
                    event.getEventType(),
                    event.getAggregateType(),
                    event.getAggregateId(),
                    event.getPayload(),
                    error,
                    event.getAttempts(),
                    clock.instant()));

            // ERROR, not WARN. Every preceding attempt already logged a WARN, and the distinguishing fact
            // about this line is that nothing further will be attempted — a side effect the system committed
            // to has been permanently abandoned, and that is an operator's problem now.
            log.error("Event {} ({}) dead-lettered after {} attempts; consumer={}, error={}. "
                            + "Nothing further will be retried. See RUNBOOKS.md RB-15.",
                    event.getId(), event.getEventType(), event.getAttempts(), consumerName, error);

            MeterRegistry registry = meters.getIfAvailable();
            if (registry != null) {
                registry.counter("nexora.outbox.dead_letter",
                        "eventType", event.getEventType(),
                        "consumer", consumerName == null ? "none" : consumerName).increment();
            }
            return true;
        } catch (DataIntegrityViolationException e) {
            // Two drain workers crossed the cap on the same row concurrently and both passed the exists
            // check. The unique index in V1023 is what caught it, which is the point of having it.
            log.debug("Concurrent dead-letter insert for event {} lost the race; the entry exists",
                    event.getId());
            return false;
        } catch (RuntimeException e) {
            log.error("Could not record a dead letter for event {} ({}). The event has exhausted its "
                            + "retries and is now invisible to the work queue; the outbox row remains "
                            + "unpublished with attempts={}.",
                    event.getId(), event.getEventType(), event.getAttempts(), e);
            return false;
        }
    }
}
