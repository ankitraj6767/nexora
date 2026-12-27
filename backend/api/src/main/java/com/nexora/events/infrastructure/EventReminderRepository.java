package com.nexora.events.infrastructure;

import com.nexora.events.domain.EventReminderEntity;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface EventReminderRepository extends JpaRepository<EventReminderEntity, UUID> {

    @Query("SELECT r FROM EventReminderEntity r "
            + "WHERE r.eventId = :eventId AND r.userId = :userId AND r.leadMinutes = :leadMinutes")
    Optional<EventReminderEntity> find(@Param("eventId") UUID eventId,
                                       @Param("userId") UUID userId,
                                       @Param("leadMinutes") int leadMinutes);

    @Query("SELECT r FROM EventReminderEntity r WHERE r.eventId = :eventId AND r.userId = :userId")
    List<EventReminderEntity> findForAttendee(@Param("eventId") UUID eventId,
                                              @Param("userId") UUID userId);

    /** Every reminder for an event, so a reschedule can move them all. */
    @Query("SELECT r FROM EventReminderEntity r WHERE r.eventId = :eventId")
    List<EventReminderEntity> findForEvent(@Param("eventId") UUID eventId);

    /**
     * Reminders that are due and unsent, oldest first.
     *
     * <p>Matches {@code events_reminder_due_idx}, which is partial on {@code sent_at IS NULL} — so a pass is an
     * index scan over exactly the rows that need work rather than a filter over every future reminder. Oldest
     * first so a backlog drains rather than the same rows being re-read.
     */
    interface DueCandidate {
        UUID getId();
        UUID getEventId();
    }

    @Query("SELECT r.id AS id, r.eventId AS eventId FROM EventReminderEntity r "
            + "WHERE r.sentAt IS NULL AND r.dueAt <= :now ORDER BY r.dueAt ASC")
    List<DueCandidate> findDue(@Param("now") Instant now, Limit limit);

    /** Re-read only after the owning event lock; a candidate may have been moved, deleted or already sent. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM EventReminderEntity r WHERE r.id = :id AND r.eventId = :eventId "
            + "AND r.sentAt IS NULL AND r.dueAt <= :now")
    Optional<EventReminderEntity> findCurrentDue(@Param("id") UUID id, @Param("eventId") UUID eventId,
                                                 @Param("now") Instant now);

    @Modifying
    @Query(value = "DELETE FROM events_reminder WHERE event_id = :eventId AND user_id = :userId",
            nativeQuery = true)
    int deleteForAttendee(@Param("eventId") UUID eventId, @Param("userId") UUID userId);
}
