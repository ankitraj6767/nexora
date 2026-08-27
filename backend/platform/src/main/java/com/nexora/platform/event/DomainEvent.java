package com.nexora.platform.event;

import java.time.Instant;
import java.util.UUID;

/**
 * A fact that has already happened.
 *
 * <p>Named in the past tense, always: {@code PostCreated}, not {@code CreatePost}. The distinction is
 * not stylistic. A command couples the producer to the consumer's behaviour and makes replay dangerous
 * — replaying "send this email" sends it twice. A fact can be replayed safely, because the consumer
 * decides what, if anything, to do about it.
 *
 * <h2>Payload discipline</h2>
 * An event carries <b>identifiers and immutable facts</b>. Never a mutable projection, never PII. Two
 * reasons:
 *
 * <ol>
 *   <li>A projection goes stale between publish and consume, and a consumer acting on stale data is a
 *       correctness bug that only appears under load.</li>
 *   <li>Events land in outbox rows, dead-letter tables, logs and (later) Kafka retention. An email
 *       address in a payload is an email address in five places with different retention policies.
 *       {@code EventPayloadPiiTest} fails the build on a field name that looks like PII.</li>
 * </ol>
 *
 * A consumer that needs current state reloads the aggregate by id and re-authorizes. That is what makes
 * a replayed event safe — and it is the same property that lets us switch transports
 * ({@code adr/0008}).
 */
public interface DomainEvent {

    /** UUIDv7, assigned when the event is appended to the outbox. The consumer idempotency key. */
    UUID eventId();

    Instant occurredAt();

    /** Stable dotted name, e.g. {@code posts.PostCreated}. Used for routing and metrics. */
    String eventType();

    /**
     * Schema version, starting at 1.
     *
     * <p>Additive changes do not bump it. Removing a field or changing the meaning of one does, and the
     * previous version stays supported for two releases.
     */
    default int schemaVersion() {
        return 1;
    }

    /**
     * Who caused this. {@code null} for a system-initiated event (expiry, retention, a scheduled job),
     * which is a meaningful distinction when a user later asks "who deleted my post" — the honest
     * answer is sometimes "a named rule, not a person".
     */
    default UUID actorId() {
        return null;
    }

    /**
     * The {@code X-Request-Id} of the request that produced this event.
     *
     * <p>Carries the correlation across the async boundary, so a worker job's span is a child of the
     * request that caused it and "why did this post never reach the feed" is one trace rather than a
     * guess.
     */
    default String correlationId() {
        return null;
    }

    /**
     * The aggregate this event is about. Becomes the Kafka partition key at Phase 7, which is what
     * gives per-aggregate ordering without any global ordering guarantee.
     */
    UUID aggregateId();

    /** Aggregate type, e.g. {@code post}. Used for outbox routing and for operational queries. */
    String aggregateType();
}
