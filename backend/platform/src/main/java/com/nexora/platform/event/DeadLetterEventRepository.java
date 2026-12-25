package com.nexora.platform.event;

import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface DeadLetterEventRepository extends JpaRepository<DeadLetterEvent, UUID> {

    /** Operator resolution must read the current ledger row under the write lock, not a stale entity. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT d FROM DeadLetterEvent d WHERE d.id = :id")
    Optional<DeadLetterEvent> findByIdForUpdate(@Param("id") UUID id);


    /**
     * Whether this event has already been dead-lettered for this consumer.
     *
     * <p>The guard that makes recording idempotent. {@code OutboxDrainWorker} reaches the exhaustion
     * condition once per failing attempt in the batch that crosses the cap, and a crash between writing the
     * dead letter and committing the batch means the same event arrives here again. Without this check an
     * operator's work queue fills with duplicates of one broken event, which is exactly the noise that makes
     * a queue get ignored.
     *
     * <p>Backed by a unique index with {@code NULLS NOT DISTINCT} ({@code V1023}), so the check is belt to
     * the database's braces: two drain workers racing on the same row cannot both insert.
     */
    boolean existsByOriginalEventIdAndConsumerName(UUID originalEventId, String consumerName);

    /**
     * How many entries are waiting for an operator.
     *
     * <p>The gauge {@code OutboxHealthMetrics} publishes, and the one alert in this area that fires on an
     * absolute value rather than a rate: one stuck event is worth looking at, because each one is a side
     * effect that was owed and never happened.
     */
    @Query("SELECT COUNT(d) FROM DeadLetterEvent d WHERE d.resolvedAt IS NULL")
    long countUnresolved();

    /**
     * Age of the oldest unresolved entry.
     *
     * <p>Distinguishes a queue somebody is working through from one nobody has opened. Count alone cannot:
     * three entries created in the last minute during a deploy is different from three that have been there
     * for a fortnight.
     */
    @Query("SELECT MIN(d.createdAt) FROM DeadLetterEvent d WHERE d.resolvedAt IS NULL")
    Instant oldestUnresolvedCreatedAt();

    /**
     * The operator work queue, oldest first.
     *
     * <p>Oldest first rather than newest: this is a queue to be drained, not a feed to be read, and the
     * entry most likely to have a user waiting behind it is the one that has been there longest.
     */
    @Query("""
            SELECT d FROM DeadLetterEvent d
             WHERE d.resolvedAt IS NULL
               AND (:eventType IS NULL OR d.eventType = :eventType)
               AND (:consumerName IS NULL OR d.consumerName = :consumerName)
             ORDER BY d.createdAt ASC
            """)
    List<DeadLetterEvent> findUnresolved(@Param("eventType") String eventType,
                                         @Param("consumerName") String consumerName,
                                         Limit limit);

    /** Grouped counts, so a dashboard can show which handler is broken without listing every entry. */
    @Query("""
            SELECT d.eventType, d.consumerName, COUNT(d)
              FROM DeadLetterEvent d
             WHERE d.resolvedAt IS NULL
             GROUP BY d.eventType, d.consumerName
             ORDER BY COUNT(d) DESC
            """)
    List<Object[]> countUnresolvedByTypeAndConsumer();

    Optional<DeadLetterEvent> findByOriginalEventIdAndConsumerName(UUID originalEventId, String consumerName);

    /**
     * Reopens a resolved entry for this event and consumer, when the event failed again after a replay.
     *
     * <p>Without this the unique index (V1023) would make a failed replay silent: the recorder finds the old,
     * resolved row, declines to insert, and the queue reads as empty while the event is abandoned for a second
     * time. The previous resolution note is kept at the front of the new one.
     */
    @org.springframework.data.jpa.repository.Modifying
    @Query(value = """
            UPDATE platform_dead_letter_event
               SET resolved_at = NULL, resolved_by = NULL,
                   resolution_note = left('Reopened: failed again. Previously: ' || coalesce(resolution_note, ''), 1000),
                   error = :error, attempts = :attempts
             WHERE original_event_id = :eventId
               AND consumer_name IS NOT DISTINCT FROM :consumer
               AND resolved_at IS NOT NULL
            """, nativeQuery = true)
    int reopenResolved(@Param("eventId") UUID eventId, @Param("consumer") String consumer,
                       @Param("error") String error, @Param("attempts") short attempts);
}
