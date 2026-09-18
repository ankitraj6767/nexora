package com.nexora.platform.event;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.UUID;

/**
 * An event that exhausted its retries and now needs a person.
 *
 * <h2>The table existed since {@code V1001} and nothing ever wrote to it</h2>
 * {@code platform_dead_letter_event} was created in the foundation migration, commented with "Requires
 * operator action; see RUNBOOKS.md RB-15", indexed for the unresolved query — and had no writer, no reader
 * and no Java type. The effect was that a handler which failed five times went quiet: {@code OutboxDrainWorker}
 * stopped reclaiming the row (its claim predicate is {@code attempts < MAX_ATTEMPTS}), the row stayed
 * unpublished forever, and the only trace was five {@code WARN} lines scrolling past days earlier.
 *
 * <p>That is the worst shape a failure can take, because every signal says healthy. The outbox depth gauge
 * counts unpublished rows, so it sits at a small non-zero number that looks like normal in-flight work. The
 * worker logs nothing further, because it is no longer trying. The user-visible symptom — a notification that
 * never arrived, a feed that never got a post — is attributed to the feature rather than the transport.
 *
 * <h2>Why a separate row rather than a flag on the outbox row</h2>
 * The outbox row is reaped. {@code deletePublishedBefore} clears published rows and the monthly partition is
 * dropped wholesale, so an outbox row is not a durable record of anything. A dead letter has to outlive the
 * retention of the queue it came from, because the operator response to it is frequently "fix the handler and
 * replay", which can be weeks after the fact.
 *
 * <p>It also carries what the outbox row cannot: {@code consumer_name}. An event with three handlers where one
 * fails is one outbox row and one specific broken consumer, and "which handler" is the first question anyone
 * asks.
 *
 * <h2>Resolution is explicit and attributed</h2>
 * {@code resolved_at}/{@code resolved_by}/{@code resolution_note} exist so that the unresolved count is a real
 * work queue rather than a number that only grows. Nothing auto-resolves: a dead letter that disappeared by
 * itself would be indistinguishable from one nobody looked at.
 */
@Entity
@Table(name = "platform_dead_letter_event")
public class DeadLetterEvent {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    /**
     * The outbox event this came from.
     *
     * <p>Not a foreign key, deliberately: the outbox is partitioned and reaped, so a reference that had to
     * stay valid would either block the reaper or leave dangling rows. The id is kept as a correlation handle
     * for an operator, and is expected to outlive the row it names.
     */
    @Column(name = "original_event_id", nullable = false, updatable = false)
    private UUID originalEventId;

    /**
     * Which handler gave up, or null when the event failed before any handler ran.
     *
     * <p>Null is meaningful rather than missing: an unparseable payload never reached a handler, so there is
     * no consumer to blame and the fix is upstream at the producer.
     */
    @Column(name = "consumer_name", length = 128, updatable = false)
    private String consumerName;

    @Column(name = "event_type", nullable = false, length = 128, updatable = false)
    private String eventType;

    @Column(name = "aggregate_type", nullable = false, length = 64, updatable = false)
    private String aggregateType;

    @Column(name = "aggregate_id", nullable = false, updatable = false)
    private UUID aggregateId;

    /**
     * The original payload, copied.
     *
     * <p>Copied rather than referenced because replay must remain possible after the outbox partition holding
     * the original has been dropped. Safe to copy for the same reason the outbox payload is safe to log:
     * {@code EventPayloadPiiTest} holds payloads to identifiers and immutable facts.
     */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "payload", nullable = false, updatable = false)
    private String payload;

    @Column(name = "error", updatable = false)
    private String error;

    @Column(name = "attempts", nullable = false, updatable = false)
    private short attempts;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "resolved_at")
    private Instant resolvedAt;

    @Column(name = "resolved_by")
    private UUID resolvedBy;

    @Column(name = "resolution_note", length = 1000)
    private String resolutionNote;

    protected DeadLetterEvent() {
        // JPA
    }

    public DeadLetterEvent(UUID id,
                           UUID originalEventId,
                           String consumerName,
                           String eventType,
                           String aggregateType,
                           UUID aggregateId,
                           String payload,
                           String error,
                           short attempts,
                           Instant createdAt) {
        this.id = id;
        this.originalEventId = originalEventId;
        this.consumerName = consumerName;
        this.eventType = eventType;
        this.aggregateType = aggregateType;
        this.aggregateId = aggregateId;
        this.payload = payload;
        this.error = error;
        this.attempts = attempts;
        this.createdAt = createdAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getOriginalEventId() {
        return originalEventId;
    }

    public String getConsumerName() {
        return consumerName;
    }

    public String getEventType() {
        return eventType;
    }

    public String getAggregateType() {
        return aggregateType;
    }

    public UUID getAggregateId() {
        return aggregateId;
    }

    public String getPayload() {
        return payload;
    }

    public String getError() {
        return error;
    }

    public short getAttempts() {
        return attempts;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getResolvedAt() {
        return resolvedAt;
    }

    public UUID getResolvedBy() {
        return resolvedBy;
    }

    public String getResolutionNote() {
        return resolutionNote;
    }

    public boolean isResolved() {
        return resolvedAt != null;
    }

    /**
     * Marks the entry handled by a named operator.
     *
     * <p>Refuses a second resolution rather than overwriting the first. Two operators closing the same entry
     * is the normal shape of an incident with several people in it, and the second one silently replacing the
     * first's note would destroy the only record of what was actually done.
     *
     * @throws IllegalStateException when already resolved; the caller turns this into a {@code 409}
     */
    public void resolve(UUID operatorId, String note, Instant at) {
        if (resolvedAt != null) {
            throw new IllegalStateException("Dead letter " + id + " is already resolved");
        }
        this.resolvedAt = at;
        this.resolvedBy = operatorId;
        this.resolutionNote = note == null
                ? null
                : note.substring(0, Math.min(note.length(), 1000));
    }

    /** Never prints the payload, for the same reason {@link OutboxEvent#toString()} does not. */
    @Override
    public String toString() {
        return "DeadLetterEvent[id=%s, originalEventId=%s, type=%s, consumer=%s, attempts=%d, resolved=%s]"
                .formatted(id, originalEventId, eventType, consumerName, attempts, resolvedAt != null);
    }
}
