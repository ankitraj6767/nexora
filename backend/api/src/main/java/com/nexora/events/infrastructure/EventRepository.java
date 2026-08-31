package com.nexora.events.infrastructure;

import com.nexora.events.domain.EventEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Events, by host, community and start time.
 *
 * <h2>Discovery is ordered by start time ascending, which is the opposite of everything else</h2>
 * Every other list in the product is newest-first. An events list is not: the thing a reader wants is what is
 * happening soonest, and a recency ordering would put an event created this morning for next December above one
 * starting tonight. {@code events_event_upcoming_idx} is on {@code (starts_at)} partial on
 * {@code state = 'SCHEDULED' AND visibility = 'PUBLIC'} for exactly this query.
 */
@Repository
public interface EventRepository extends JpaRepository<EventEntity, UUID> {

    @Query("SELECT e FROM EventEntity e WHERE e.id = :id")
    Optional<EventEntity> findAnyById(@Param("id") UUID id);

    @Query("SELECT e FROM EventEntity e WHERE e.id IN :ids")
    List<EventEntity> findAllByIdIn(@Param("ids") Collection<UUID> ids);

    // ------------------------------------------------------------------ discovery

    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.state = 'SCHEDULED' AND e.visibility = 'PUBLIC' AND e.startsAt >= :from
             ORDER BY e.startsAt ASC, e.id ASC
            """)
    List<EventEntity> findUpcomingFirstPage(@Param("from") Instant from, Limit limit);

    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.state = 'SCHEDULED' AND e.visibility = 'PUBLIC' AND e.startsAt >= :from
               AND (e.startsAt > :after OR (e.startsAt = :after AND e.id > :afterId))
             ORDER BY e.startsAt ASC, e.id ASC
            """)
    List<EventEntity> findUpcomingAfter(@Param("from") Instant from,
                                        @Param("after") Instant after,
                                        @Param("afterId") UUID afterId,
                                        Limit limit);

    /** Ascending keyset, so the tiebreak is {@code >} rather than {@code <}. */
    default List<EventEntity> findUpcoming(Instant from, Instant after, UUID afterId, Limit limit) {
        return after == null || afterId == null
                ? findUpcomingFirstPage(from, limit)
                : findUpcomingAfter(from, after, afterId, limit);
    }

    // ------------------------------------------------------------------ by host and container

    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.hostId = :hostId
             ORDER BY e.startsAt DESC, e.id DESC
            """)
    List<EventEntity> findByHost(@Param("hostId") UUID hostId, Limit limit);

    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.communityId = :communityId AND e.state = 'SCHEDULED' AND e.startsAt >= :from
             ORDER BY e.startsAt ASC, e.id ASC
            """)
    List<EventEntity> findUpcomingInCommunity(@Param("communityId") UUID communityId,
                                              @Param("from") Instant from,
                                              Limit limit);

    @Query("SELECT COUNT(e) FROM EventEntity e WHERE e.hostId = :hostId AND e.createdAt >= :since")
    long countByHostSince(@Param("hostId") UUID hostId, @Param("since") Instant since);

    /** Public upcoming events as a recommendation candidate set, soonest first. */
    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.state = 'SCHEDULED' AND e.visibility = 'PUBLIC' AND e.startsAt >= :from
             ORDER BY e.goingCount DESC, e.startsAt ASC
            """)
    List<EventEntity> findCandidates(@Param("from") Instant from, Limit limit);

    // ------------------------------------------------------------------ maintenance

    /**
     * Scheduled events whose end has passed, for the completion worker.
     *
     * <p>{@code COALESCE(ends_at, starts_at)} because an event with no stated end is treated as finishing when it
     * starts — which is right for a one-off announcement and is why the column is nullable. Native, because JPQL
     * has no {@code COALESCE} that the query planner will index here.
     */
    @Query(value = """
            SELECT * FROM events_event
             WHERE state = 'SCHEDULED' AND COALESCE(ends_at, starts_at) < :before
             ORDER BY COALESCE(ends_at, starts_at) ASC
             LIMIT :batch
            """, nativeQuery = true)
    List<EventEntity> findCompletable(@Param("before") Instant before, @Param("batch") int batch);

    /**
     * Adjusts the attendance counters by deltas, in one statement.
     *
     * <p>Targeted increments rather than read-modify-write, so two people RSVPing in the same millisecond cannot
     * both read {@code n} and both write {@code n+1}. The entity also has a SET method, used only by the erasure
     * path, which must be idempotent — the two exist for different callers and the difference matters.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE events_event
               SET going_count      = GREATEST(0, going_count + :goingDelta),
                   interested_count = GREATEST(0, interested_count + :interestedDelta)
             WHERE id = :eventId
            """, nativeQuery = true)
    void adjustCounts(@Param("eventId") UUID eventId,
                      @Param("goingDelta") int goingDelta,
                      @Param("interestedDelta") int interestedDelta);

    /** Recomputes both counters from the attendee rows. Idempotent, for the erasure path. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE events_event
               SET going_count = (SELECT COUNT(*) FROM events_attendee a
                                   WHERE a.event_id = :eventId AND a.status = 'GOING'),
                   interested_count = (SELECT COUNT(*) FROM events_attendee a
                                        WHERE a.event_id = :eventId AND a.status = 'INTERESTED')
             WHERE id = :eventId
            """, nativeQuery = true)
    void recountAttendance(@Param("eventId") UUID eventId);
}
