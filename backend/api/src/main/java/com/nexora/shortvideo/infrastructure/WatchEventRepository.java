package com.nexora.shortvideo.infrastructure;

import com.nexora.shortvideo.domain.WatchEventEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.UUID;

/**
 * Append-only watch telemetry.
 *
 * <p>No read method returns rows. That is deliberate rather than an omission: the only legitimate reads of this
 * table are aggregates, and a {@code findByItem} would immediately be reached for by something wanting to show
 * an author who watched their video — which is a surveillance surface the product does not offer. Aggregates go
 * through {@link #countByItemAndEvent}.
 */
@Repository
public interface WatchEventRepository extends JpaRepository<WatchEventEntity, UUID> {

    /** Serialize the same viewer's ordinary retry and resume writes for one reel. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(
                concat('nexora:shortvideo:watch-viewer:v1:', CAST(:itemId AS text), ':', CAST(:viewerId AS text)), 0))
            """, nativeQuery = true)
    Integer lockViewer(@Param("itemId") UUID itemId, @Param("viewerId") UUID viewerId);

    /**
     * Whether this viewer has already reported this event for this item recently.
     *
     * <p>The deduplication window. A client that retries a telemetry batch after a network failure must not
     * double-count a start, and the counters are increments rather than recomputable totals — so the guard has
     * to be here. Scoped by time rather than absolute, because a genuine second watch an hour later <em>is</em> a
     * second start.
     */
    @Query("""
            SELECT COUNT(e) FROM WatchEventEntity e
             WHERE e.itemId = :itemId AND e.viewerId = :viewerId AND e.event = :event
               AND e.createdAt >= :since
            """)
    long countRecent(@Param("itemId") UUID itemId,
                     @Param("viewerId") UUID viewerId,
                     @Param("event") String event,
                     @Param("since") Instant since);

    @Query("SELECT COUNT(e) FROM WatchEventEntity e WHERE e.itemId = :itemId AND e.event = :event")
    long countByItemAndEvent(@Param("itemId") UUID itemId, @Param("event") String event);

    /**
     * Drops telemetry older than the retention horizon.
     *
     * <p>Bounded by {@code limit} so one pass cannot hold a long transaction on the largest table in the
     * database. Native because JPQL has no {@code LIMIT} on a bulk delete, and an unbounded delete here is the
     * one statement in the codebase most likely to take a table lock long enough to matter.
     */
    @Modifying
    @Query(value = """
            DELETE FROM shortvideo_watch_event
             WHERE id IN (
                SELECT id FROM shortvideo_watch_event WHERE created_at < :before
                 ORDER BY created_at LIMIT :batch
             )
            """, nativeQuery = true)
    int deleteOlderThan(@Param("before") Instant before, @Param("batch") int batch);

    @Modifying
    @Query(value = "DELETE FROM shortvideo_watch_event WHERE viewer_id = :viewerId", nativeQuery = true)
    int deleteByViewer(@Param("viewerId") UUID viewerId);
}
