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

    /** Serialize host/cohost mutations before loading the event. The lock is compatible with attendee FK key shares. */
    @Query(value = """
            SELECT e.id FROM events_event e
             WHERE e.id = :id AND (e.host_id = :actorId OR (:allowSelf AND EXISTS (
                 SELECT 1 FROM events_cohost c WHERE c.event_id = e.id AND c.user_id = :actorId)))
               FOR NO KEY UPDATE OF e
            """, nativeQuery = true)
    List<UUID> lockCohostMutation(@Param("id") UUID id, @Param("actorId") UUID actorId,
                                  @Param("allowSelf") boolean allowSelf);

    /** The scheduler shares the event-first lock order of management and RSVP writes. */
    @Query(value = "SELECT id FROM events_event WHERE id = :id FOR NO KEY UPDATE", nativeQuery = true)
    List<UUID> lockScheduleEvent(@Param("id") UUID id);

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

    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.state = 'SCHEDULED' AND e.visibility = 'PUBLIC' AND e.startsAt >= :from AND e.startsAt < :before
             ORDER BY e.startsAt ASC, e.id ASC
            """)
    List<EventEntity> findUpcomingInDateRangeFirst(@Param("from") Instant from,
                                                    @Param("before") Instant before, Limit limit);

    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.state = 'SCHEDULED' AND e.visibility = 'PUBLIC' AND e.startsAt >= :from AND e.startsAt < :before
               AND (e.startsAt > :after OR (e.startsAt = :after AND e.id > :afterId))
             ORDER BY e.startsAt ASC, e.id ASC
            """)
    List<EventEntity> findUpcomingInDateRangeAfter(@Param("from") Instant from, @Param("before") Instant before,
                                                    @Param("after") Instant after, @Param("afterId") UUID afterId,
                                                    Limit limit);

    // ------------------------------------------------------------------ by host and container

    @Query("""
            SELECT e.id FROM EventEntity e
             WHERE e.hostId = :hostId
             ORDER BY e.startsAt DESC, e.id DESC
            """)
    List<UUID> findHostedIds(@Param("hostId") UUID hostId, Limit limit);

    /**
     * "Mine": owner-host or current GOING/INTERESTED. The union deduplicates host/RSVP overlap.
     * Each event lookup is by its primary key from the caller's own indexed relationship set.
     * LATERAL LIMIT 1 prevents an unrelated global event scan while sorting the owner's candidates.
     */
    @Query(value = """
            SELECT e.* FROM (
                SELECT id AS event_id FROM events_event WHERE host_id=:userId
                UNION
                SELECT event_id FROM events_attendee WHERE user_id=:userId
                  AND status IN ('GOING','INTERESTED')
            ) own
            CROSS JOIN LATERAL (SELECT x.* FROM events_event x WHERE x.id=own.event_id LIMIT 1) e
            ORDER BY e.starts_at DESC,e.id DESC LIMIT :size
            """, nativeQuery = true)
    List<EventEntity> findMineFirst(@Param("userId") UUID userId, @Param("size") int size);

    @Query(value = """
            SELECT e.* FROM (
                SELECT id AS event_id FROM events_event WHERE host_id=:userId
                UNION
                SELECT event_id FROM events_attendee WHERE user_id=:userId
                  AND status IN ('GOING','INTERESTED')
            ) own
            CROSS JOIN LATERAL (
                SELECT x.* FROM events_event x WHERE x.id=own.event_id
                  AND (x.starts_at,x.id)<(:before,:beforeId) LIMIT 1
            ) e
            ORDER BY e.starts_at DESC,e.id DESC LIMIT :size
            """, nativeQuery = true)
    List<EventEntity> findMineAfter(@Param("userId") UUID userId, @Param("before") Instant before,
                                    @Param("beforeId") UUID beforeId, @Param("size") int size);

    /** Received invitations only, retaining the existing start-time ascending sort. */
    @Query(value = """
            SELECT e.* FROM events_invite i
            CROSS JOIN LATERAL (SELECT x.* FROM events_event x WHERE x.id=i.event_id LIMIT 1) e
            WHERE i.invitee_id=:userId
            ORDER BY e.starts_at ASC,e.id ASC LIMIT :size
            """, nativeQuery = true)
    List<EventEntity> findInvitationsFirst(@Param("userId") UUID userId, @Param("size") int size);

    @Query(value = """
            SELECT e.* FROM events_invite i
            CROSS JOIN LATERAL (
                SELECT x.* FROM events_event x WHERE x.id=i.event_id
                  AND (x.starts_at,x.id)>(:after,:afterId) LIMIT 1
            ) e
            WHERE i.invitee_id=:userId
            ORDER BY e.starts_at ASC,e.id ASC LIMIT :size
            """, nativeQuery = true)
    List<EventEntity> findInvitationsAfter(@Param("userId") UUID userId, @Param("after") Instant after,
                                           @Param("afterId") UUID afterId, @Param("size") int size);

    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.communityId = :communityId AND e.state = 'SCHEDULED' AND e.startsAt >= :from
             ORDER BY e.startsAt ASC, e.id ASC
            """)
    List<EventEntity> findUpcomingInCommunity(@Param("communityId") UUID communityId,
                                              @Param("from") Instant from,
                                              Limit limit);

    /** Serialize the existing daily creation cap for one host, even before their first event. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:events:create-host:v1:', CAST(:hostId AS text)), 0))
            """, nativeQuery = true)
    Integer lockCreationHost(@Param("hostId") UUID hostId);

    @Query("SELECT COUNT(e) FROM EventEntity e WHERE e.hostId = :hostId AND e.createdAt >= :since")
    long countByHostSince(@Param("hostId") UUID hostId, @Param("since") Instant since);

    /** Public upcoming events as a recommendation candidate set, soonest first. */
    @Query("""
            SELECT e FROM EventEntity e
             WHERE e.state = 'SCHEDULED' AND e.visibility = 'PUBLIC' AND e.startsAt >= :from
             ORDER BY e.goingCount DESC, e.startsAt ASC
            """)
    List<EventEntity> findCandidates(@Param("from") Instant from, Limit limit);

    // ------------------------------------------------------------------ search

    /**
     * Full-text and partial-title search, soonest first, keyset on {@code (starts_at, id)} ascending.
     *
     * <h2>The candidate set, and what it is not</h2>
     * Two match paths, OR-ed: {@code search_vector} (V1065; title, location, description) for words, and a
     * trigram-indexed {@code lower(title) LIKE '%…%'} for the half-typed word a tsquery cannot match. Both
     * predicates are GIN-indexed, so the planner can combine them with a BitmapOr rather than scanning.
     *
     * <p>This is a candidate set, not the authorization decision. {@code EventGate.visible} runs on every row
     * and decides the host audience, blocks, the community read rule and the invite list. The one gate stage
     * applied here too is the invite list for {@code PRIVATE} events — the viewer must host, co-host or be
     * invited — because that is answerable from this module's own tables, and leaving it to the gate would let
     * other people's private events fill the candidate window only to be dropped. It is a pre-filter: the gate
     * repeats the check.
     *
     * <p>{@code :upcoming} keeps scheduled events that have not ended ({@code COALESCE(ends_at, starts_at)}, the
     * same end the completion worker uses), so an event in progress is still found. Cancelled events are never
     * candidates. Keyed on {@code starts_at} truncated to milliseconds, the precision a cursor carries.
     */
    @Query(value = """
            SELECT e.* FROM events_event e
             WHERE e.state <> 'CANCELLED'
               AND (e.search_vector @@ websearch_to_tsquery('simple', :query)
                    OR lower(e.title) LIKE :contains ESCAPE '\\')
               AND (e.visibility <> 'PRIVATE'
                    OR (:viewerId IS NOT NULL AND (
                           e.host_id = CAST(:viewerId AS uuid)
                        OR EXISTS (SELECT 1 FROM events_invite i
                                    WHERE i.event_id = e.id AND i.invitee_id = CAST(:viewerId AS uuid))
                        OR EXISTS (SELECT 1 FROM events_cohost c
                                    WHERE c.event_id = e.id AND c.user_id = CAST(:viewerId AS uuid)))))
               AND (:upcoming = false
                    OR (e.state = 'SCHEDULED' AND COALESCE(e.ends_at, e.starts_at) >= :now))
               AND (:first
                    OR date_trunc('milliseconds', e.starts_at) > :afterAt
                    OR (date_trunc('milliseconds', e.starts_at) = :afterAt AND e.id > CAST(:afterId AS uuid)))
             ORDER BY date_trunc('milliseconds', e.starts_at) ASC, e.id ASC
             LIMIT :size
            """, nativeQuery = true)
    List<EventEntity> searchAscending(@Param("query") String query,
                                      @Param("contains") String contains,
                                      @Param("viewerId") String viewerId,
                                      @Param("upcoming") boolean upcoming,
                                      @Param("now") Instant now,
                                      @Param("first") boolean first,
                                      @Param("afterAt") Instant afterAt,
                                      @Param("afterId") String afterId,
                                      @Param("size") int size);

    /**
     * {@link #searchAscending} newest first, for {@code upcoming=false}: somebody looking through past events
     * wants the most recent ones, not the oldest the platform ever hosted.
     */
    @Query(value = """
            SELECT e.* FROM events_event e
             WHERE e.state <> 'CANCELLED'
               AND (e.search_vector @@ websearch_to_tsquery('simple', :query)
                    OR lower(e.title) LIKE :contains ESCAPE '\\')
               AND (e.visibility <> 'PRIVATE'
                    OR (:viewerId IS NOT NULL AND (
                           e.host_id = CAST(:viewerId AS uuid)
                        OR EXISTS (SELECT 1 FROM events_invite i
                                    WHERE i.event_id = e.id AND i.invitee_id = CAST(:viewerId AS uuid))
                        OR EXISTS (SELECT 1 FROM events_cohost c
                                    WHERE c.event_id = e.id AND c.user_id = CAST(:viewerId AS uuid)))))
               AND (:first
                    OR date_trunc('milliseconds', e.starts_at) < :afterAt
                    OR (date_trunc('milliseconds', e.starts_at) = :afterAt AND e.id < CAST(:afterId AS uuid)))
             ORDER BY date_trunc('milliseconds', e.starts_at) DESC, e.id DESC
             LIMIT :size
            """, nativeQuery = true)
    List<EventEntity> searchDescending(@Param("query") String query,
                                       @Param("contains") String contains,
                                       @Param("viewerId") String viewerId,
                                       @Param("first") boolean first,
                                       @Param("afterAt") Instant afterAt,
                                       @Param("afterId") String afterId,
                                       @Param("size") int size);

    // ------------------------------------------------------------------ maintenance

    /**
     * Scheduled events whose end has passed, for the completion worker.
     *
     * <p>{@code COALESCE(ends_at, starts_at)} because an event with no stated end is treated as finishing when it
     * starts — which is right for a one-off announcement and is why the column is nullable. Native, because JPQL
     * has no {@code COALESCE} that the query planner will index here.
     */
    @Query(value = """
            SELECT id FROM events_event
             WHERE state = 'SCHEDULED' AND COALESCE(ends_at, starts_at) < :before
             ORDER BY COALESCE(ends_at, starts_at) ASC
             LIMIT :batch
            """, nativeQuery = true)
    List<UUID> findCompletable(@Param("before") Instant before, @Param("batch") int batch);

    /** Change only the current state, with the due predicate repeated after any concurrent row writer. */
    @Modifying
    @Query(value = """
            UPDATE events_event SET state = 'COMPLETED'
             WHERE id = :id AND state = 'SCHEDULED' AND COALESCE(ends_at, starts_at) < :before
            """, nativeQuery = true)
    int completeIfDue(@Param("id") UUID id, @Param("before") Instant before);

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
