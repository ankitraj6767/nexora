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
 * A row in the transactional outbox.
 *
 * <p>Written in the <b>same transaction</b> as the state change it describes. That single property is
 * what removes the gap where a process dies after committing a post but before publishing
 * {@code PostCreated} — a gap that is silent, unrecoverable, and typically discovered weeks later from
 * a user complaint ({@code adr/0008}).
 *
 * <p>The table is partitioned monthly by {@code created_at}, so cleaning up published rows is a
 * partition drop rather than a mass delete that fights autovacuum.
 */
@Entity
@Table(name = "platform_outbox_event")
public class OutboxEvent {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "aggregate_type", nullable = false, length = 64, updatable = false)
    private String aggregateType;

    @Column(name = "aggregate_id", nullable = false, updatable = false)
    private UUID aggregateId;

    @Column(name = "event_type", nullable = false, length = 128, updatable = false)
    private String eventType;

    @Column(name = "schema_version", nullable = false, updatable = false)
    private int schemaVersion;

    /**
     * The serialised event.
     *
     * <p>{@code jsonb} rather than {@code text} so that an operator can query the outbox during an
     * incident ("which posts are stuck") without deserialising in application code.
     */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "payload", nullable = false, updatable = false)
    private String payload;

    @Column(name = "actor_id", updatable = false)
    private UUID actorId;

    @Column(name = "correlation_id", length = 64, updatable = false)
    private String correlationId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Null until the drain worker has published it. The drain query filters on exactly this. */
    @Column(name = "published_at")
    private Instant publishedAt;

    @Column(name = "attempts", nullable = false)
    private short attempts;

    /** Last failure, for operator diagnosis. Redacted before being stored. */
    @Column(name = "last_error", length = 1000)
    private String lastError;

    protected OutboxEvent() {
        // JPA
    }

    public OutboxEvent(UUID id,
                       String aggregateType,
                       UUID aggregateId,
                       String eventType,
                       int schemaVersion,
                       String payload,
                       UUID actorId,
                       String correlationId,
                       Instant createdAt) {
        this.id = id;
        this.aggregateType = aggregateType;
        this.aggregateId = aggregateId;
        this.eventType = eventType;
        this.schemaVersion = schemaVersion;
        this.payload = payload;
        this.actorId = actorId;
        this.correlationId = correlationId;
        this.createdAt = createdAt;
        this.attempts = 0;
    }

    public UUID getId() {
        return id;
    }

    public String getAggregateType() {
        return aggregateType;
    }

    public UUID getAggregateId() {
        return aggregateId;
    }

    public String getEventType() {
        return eventType;
    }

    public int getSchemaVersion() {
        return schemaVersion;
    }

    public String getPayload() {
        return payload;
    }

    public UUID getActorId() {
        return actorId;
    }

    public String getCorrelationId() {
        return correlationId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getPublishedAt() {
        return publishedAt;
    }

    public short getAttempts() {
        return attempts;
    }

    public String getLastError() {
        return lastError;
    }

    public void markPublished(Instant at) {
        this.publishedAt = at;
        this.lastError = null;
    }

    /** Records a failed attempt. The error is truncated so one huge message cannot bloat the row. */
    public void markFailed(String error) {
        this.attempts = (short) (this.attempts + 1);
        this.lastError = error == null
                ? null
                : error.substring(0, Math.min(error.length(), 1000));
    }

    public boolean isExhausted(int maxAttempts) {
        return attempts >= maxAttempts;
    }

    /** Never prints the payload: it would defeat the no-PII-in-logs rule if a payload ever slipped. */
    @Override
    public String toString() {
        return "OutboxEvent[id=%s, type=%s, aggregate=%s/%s, attempts=%d, published=%s]"
                .formatted(id, eventType, aggregateType, aggregateId, attempts, publishedAt != null);
    }
}
