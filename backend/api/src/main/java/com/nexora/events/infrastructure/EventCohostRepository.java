package com.nexora.events.infrastructure;

import com.nexora.events.domain.EventCohostEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface EventCohostRepository
        extends JpaRepository<EventCohostEntity, EventCohostEntity.Key> {

    @Query("SELECT COUNT(c) > 0 FROM EventCohostEntity c "
            + "WHERE c.eventId = :eventId AND c.userId = :userId")
    boolean isCohost(@Param("eventId") UUID eventId, @Param("userId") UUID userId);

    @Query("SELECT c.userId FROM EventCohostEntity c WHERE c.eventId = :eventId ORDER BY c.createdAt ASC")
    List<UUID> findCohostIds(@Param("eventId") UUID eventId, Limit limit);

    /** Co-host ids for a whole page of events, so a list surface is not N+1. */
    @Query("SELECT c FROM EventCohostEntity c WHERE c.eventId IN :eventIds")
    List<EventCohostEntity> findForEvents(@Param("eventIds") Collection<UUID> eventIds);

    /** Which candidates this viewer co-hosts. The reader gate needs membership, not every co-host identity. */
    @Query("SELECT c.eventId FROM EventCohostEntity c WHERE c.userId = :userId AND c.eventId IN :eventIds")
    List<UUID> findCohostedAmong(@Param("userId") UUID userId,
                                @Param("eventIds") Collection<UUID> eventIds);

    @Query("SELECT c FROM EventCohostEntity c WHERE c.eventId = :eventId AND c.userId = :userId")
    java.util.Optional<EventCohostEntity> find(@Param("eventId") UUID eventId,
                                               @Param("userId") UUID userId);
}
