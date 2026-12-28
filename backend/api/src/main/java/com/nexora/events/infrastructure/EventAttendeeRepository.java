package com.nexora.events.infrastructure;

import com.nexora.events.domain.EventAttendeeEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface EventAttendeeRepository
        extends JpaRepository<EventAttendeeEntity, EventAttendeeEntity.Key> {

    @Query("SELECT a FROM EventAttendeeEntity a WHERE a.eventId = :eventId AND a.userId = :userId")
    Optional<EventAttendeeEntity> find(@Param("eventId") UUID eventId, @Param("userId") UUID userId);

    /** The roster, most recent answer first. Host-only at the service layer. */
    @Query("""
            SELECT a FROM EventAttendeeEntity a
             WHERE a.eventId = :eventId AND a.status IN :statuses
             ORDER BY a.updatedAt DESC, a.userId DESC
            """)
    List<EventAttendeeEntity> findRoster(@Param("eventId") UUID eventId,
                                         @Param("statuses") Collection<String> statuses,
                                         Limit limit);

    /** The roster after a keyset position, same order. Two queries rather than a nullable one, as for discovery. */
    @Query("""
            SELECT a FROM EventAttendeeEntity a
             WHERE a.eventId = :eventId AND a.status IN :statuses
               AND (a.updatedAt < :after OR (a.updatedAt = :after AND a.userId < :afterId))
             ORDER BY a.updatedAt DESC, a.userId DESC
            """)
    List<EventAttendeeEntity> findRosterAfter(@Param("eventId") UUID eventId,
                                              @Param("statuses") Collection<String> statuses,
                                              @Param("after") java.time.Instant after,
                                              @Param("afterId") UUID afterId,
                                              Limit limit);

    /**
     * Who to notify about a cancellation or a reschedule.
     *
     * <p>Excludes {@code NOT_GOING}, which is the reason storing a decline is worth a row: without it the query
     * cannot tell somebody who said no from somebody who never answered, so it would notify both.
     */
    @Query("""
            SELECT a.userId FROM EventAttendeeEntity a
             WHERE a.eventId = :eventId AND a.status IN ('GOING', 'INTERESTED')
             ORDER BY a.userId ASC
            """)
    List<UUID> findNotifiable(@Param("eventId") UUID eventId, Limit limit);

    /** Current event counters and the viewer's own answer from one statement snapshot. */
    @Query("""
            SELECT new com.nexora.events.infrastructure.EventAttendanceReadRow(
                e.id, e.goingCount, e.interestedCount, a.status)
            FROM EventEntity e
            LEFT JOIN EventAttendeeEntity a ON a.eventId = e.id AND a.userId = :viewerId
            WHERE e.id IN :eventIds
            """)
    List<EventAttendanceReadRow> readAttendanceSnapshots(@Param("viewerId") UUID viewerId,
                                                         @Param("eventIds") Collection<UUID> eventIds);

    /** The caller's answers across a set of events, in one query. Keeps a discovery page from being N+1. */
    @Query("SELECT a FROM EventAttendeeEntity a "
            + "WHERE a.userId = :userId AND a.eventId IN :eventIds")
    List<EventAttendeeEntity> findForViewer(@Param("userId") UUID userId,
                                            @Param("eventIds") Collection<UUID> eventIds);

    /** Events the account has answered, most recent answer first. */
    @Query("SELECT a FROM EventAttendeeEntity a WHERE a.userId = :userId "
            + "AND a.status IN :statuses ORDER BY a.updatedAt DESC")
    List<EventAttendeeEntity> findByUser(@Param("userId") UUID userId,
                                         @Param("statuses") Collection<String> statuses,
                                         Limit limit);

    /** Bounded scalar recount candidates; do not materialize the account's entire attendance history. */
    @Query("SELECT a.eventId FROM EventAttendeeEntity a WHERE a.userId = :userId ORDER BY a.eventId ASC")
    List<UUID> findAnsweredIds(@Param("userId") UUID userId, Limit limit);
}
