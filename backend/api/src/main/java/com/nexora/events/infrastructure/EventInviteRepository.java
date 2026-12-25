package com.nexora.events.infrastructure;

import com.nexora.events.domain.EventInviteEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface EventInviteRepository
        extends JpaRepository<EventInviteEntity, EventInviteEntity.Key> {

    @Query("SELECT COUNT(i) > 0 FROM EventInviteEntity i "
            + "WHERE i.eventId = :eventId AND i.inviteeId = :userId")
    boolean isInvited(@Param("eventId") UUID eventId, @Param("userId") UUID userId);

    /**
     * Which of these events the viewer was invited to. One query for a discovery page.
     *
     * <p>Also the custom-audience membership check for a {@code PRIVATE} event, which is why it exists in a batch
     * form: the visibility gate runs over a whole page and asking per event would be the N+1 that makes the gate
     * too expensive to apply on a list.
     */
    @Query("SELECT i.eventId FROM EventInviteEntity i "
            + "WHERE i.inviteeId = :userId AND i.eventId IN :eventIds")
    List<UUID> findInvitedAmong(@Param("userId") UUID userId,
                                @Param("eventIds") Collection<UUID> eventIds);

    /** Invitations the account has received, newest first. */
    @Query("SELECT i FROM EventInviteEntity i WHERE i.inviteeId = :userId ORDER BY i.createdAt DESC")
    List<EventInviteEntity> findByInvitee(@Param("userId") UUID userId, Limit limit);

    /** Invitations for the requested attendee page only, regardless of total event size. */
    @Query("SELECT i.inviteeId FROM EventInviteEntity i "
            + "WHERE i.eventId = :eventId AND i.inviteeId IN :userIds")
    List<UUID> findInviteeIdsAmong(@Param("eventId") UUID eventId,
                                  @Param("userIds") Collection<UUID> userIds);

    @Query("SELECT COUNT(i) FROM EventInviteEntity i WHERE i.eventId = :eventId")
    long countByEvent(@Param("eventId") UUID eventId);
}
