package com.nexora.platform.event;

import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Repository
public interface OutboxEventRepository extends JpaRepository<OutboxEvent, UUID> {

    /**
     * Claims a batch of unpublished events.
     *
     * <p>{@code PESSIMISTIC_WRITE} plus {@code SKIP_LOCKED} is what allows several drain workers to run
     * concurrently: each claims a disjoint batch, and a worker never blocks waiting for another's rows.
     * Without {@code SKIP_LOCKED} the second worker would serialise behind the first and add latency
     * rather than throughput.
     *
     * <p>Ordered by {@code id} — which, because ids are UUIDv7, is chronological. That gives
     * per-aggregate ordering for free without an extra sort column.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@jakarta.persistence.QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("""
            SELECT e FROM OutboxEvent e
             WHERE e.publishedAt IS NULL
               AND e.attempts < :maxAttempts
             ORDER BY e.id ASC
            """)
    List<OutboxEvent> claimUnpublished(@Param("maxAttempts") int maxAttempts, Limit limit);

    /** Depth gauge for {@code nexora_outbox_depth}. */
    @Query("SELECT COUNT(e) FROM OutboxEvent e WHERE e.publishedAt IS NULL")
    long countUnpublished();

    /**
     * Age of the oldest unpublished event, which is the signal that actually matters.
     *
     * <p>Depth alone is misleading: 100 000 rows draining in two seconds is healthy, while 3 rows stuck
     * for an hour is an incident. The alert in {@code OBSERVABILITY.md} §7.1 fires on age.
     */
    @Query("SELECT MIN(e.createdAt) FROM OutboxEvent e WHERE e.publishedAt IS NULL")
    Instant oldestUnpublishedCreatedAt();

    /** Events that have exhausted their retries and need an operator. */
    @Query("""
            SELECT e FROM OutboxEvent e
             WHERE e.publishedAt IS NULL
               AND e.attempts >= :maxAttempts
             ORDER BY e.createdAt ASC
            """)
    List<OutboxEvent> findExhausted(@Param("maxAttempts") int maxAttempts, Limit limit);

    /**
     * Reaps published rows.
     *
     * <p>Deletes rather than relying only on the monthly partition drop, because a busy month would
     * otherwise keep tens of millions of published rows in the live partition and slow the drain index.
     */
    @Modifying
    @Query("DELETE FROM OutboxEvent e WHERE e.publishedAt IS NOT NULL AND e.publishedAt < :before")
    int deletePublishedBefore(@Param("before") Instant before);
}
