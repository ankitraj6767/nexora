package com.nexora.events.domain;

import com.nexora.events.api.EventEvents;
import com.nexora.events.infrastructure.EventReminderRepository;
import com.nexora.events.infrastructure.EventRepository;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Fires reminders and marks finished events complete.
 *
 * <h2>Reminders go through the outbox, not straight to the tray</h2>
 * The worker publishes {@code EventReminderDue} and {@code notifications} turns it into a notification. That extra
 * hop is what makes a reminder respect preferences, quiet hours and the per-pair budget like everything else — a
 * reminder written directly to the tray would be the one notification a user cannot turn off, and that category is
 * reserved for security and enforcement.
 *
 * <h2>Marking complete is bookkeeping, not enforcement</h2>
 * A finished event stops accepting RSVPs because {@code EventService} compares the clock, not because the flag was
 * set. So a worker outage delays a label rather than letting somebody RSVP to last week's event.
 */
@Component
public class EventScheduleWorker {

    private static final Logger log = LoggerFactory.getLogger(EventScheduleWorker.class);

    /** Reminders fired per pass. Bounded so one backlog cannot hold a transaction open. */
    private static final Limit REMINDER_BATCH = Limit.of(500);

    /** Events completed per pass. */
    private static final int COMPLETION_BATCH = 500;

    private final EventRepository events;
    private final EventReminderRepository reminders;
    private final DomainEventPublisher domainEvents;
    /**
     * One transaction per pass, opened explicitly.
     *
     * <p>An explicit template rather than {@code @Transactional} on the two pass methods, for the reason
     * {@link com.nexora.platform.event.OutboxDrainWorker} already records: the scheduler calls {@link #run},
     * {@code run} calls the passes on {@code this}, and a self-invocation never goes through the Spring proxy — so
     * the annotations were silently inert and both passes ran with no transaction at all.
     *
     * <p>That was not theoretical. {@code DomainEventPublisher} refuses to append outside a transaction, so
     * {@link #fireDueReminders} threw {@code IllegalStateException} on every pass that found a due reminder, was
     * caught by {@code run}'s own {@code catch}, and logged at WARN once a minute — which meant event reminders had
     * never been delivered. The log line was the only symptom, and it read like a transient failure.
     *
     * <p>{@code REQUIRES_NEW}, matching the drain worker: a scheduled pass is a unit of work in its own right and
     * must never silently enlist in a caller's transaction if one is ever introduced above it.
     */
    private final TransactionTemplate passTransaction;
    private final Clock clock;

    public EventScheduleWorker(EventRepository events,
                               EventReminderRepository reminders,
                               DomainEventPublisher domainEvents,
                               PlatformTransactionManager transactions,
                               Clock clock) {
        this.events = events;
        this.reminders = reminders;
        this.domainEvents = domainEvents;
        this.passTransaction = new TransactionTemplate(transactions);
        this.passTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock;
    }

    /**
     * One pass over each.
     *
     * <p>Every minute. A reminder set for "one hour before" that fires up to sixty seconds late is a reminder that
     * arrived on time; a per-second schedule would multiply the cost of an idle system by sixty for no benefit,
     * because both queries are index scans that find nothing when there is nothing to do.
     *
     * <p>The two are in separate transactions so a failure in one does not roll back the other — a reminder that
     * fired must stay fired even if the completion pass then throws.
     */
    @Scheduled(fixedDelayString = "${nexora.events.schedule-interval:PT1M}")
    public void run() {
        try {
            passTransaction.executeWithoutResult(status -> fireDueReminders());
        } catch (RuntimeException e) {
            log.warn("Event reminder pass failed: {}", e.toString());
        }
        try {
            passTransaction.executeWithoutResult(status -> completeFinishedEvents());
        } catch (RuntimeException e) {
            log.warn("Event completion pass failed: {}", e.toString());
        }
    }

    /**
     * Publishes {@code EventReminderDue} for every reminder that has come due.
     *
     * <p>{@code sent_at} is set in the same transaction as the publish, so the outbox row and the flag commit
     * together — an at-least-once delivery is possible only if the drain re-runs, which is what the notification
     * service's duplicate check already handles.
     *
     * <p>A reminder whose event has since been cancelled is discarded rather than fired. Cancelling already deletes
     * unsent reminders, so this is the race where a cancel and a due time land in the same minute — and telling
     * somebody about an event that was just called off is the worst notification the product can send.
     *
     * <p>Deliberately <b>not</b> annotated {@code @Transactional}: {@link #run} wraps it in
     * {@link #passTransaction} instead, because the annotation on a method called from within the same bean is
     * inert. Callers other than {@code run} — the tests — must open their own transaction.
     */
    public void fireDueReminders() {
        Instant now = clock.instant();
        List<EventReminderRepository.DueCandidate> due = reminders.findDue(now, REMINDER_BATCH);
        if (due.isEmpty()) {
            return;
        }

        int fired = 0;
        int discarded = 0;
        // Select the oldest bounded window, then acquire event locks in one consistent order.
        // Scalar candidates avoid keeping a stale managed reminder while a manager/RSVP transaction commits.
        for (EventReminderRepository.DueCandidate candidate : due.stream()
                .sorted(Comparator.comparing(EventReminderRepository.DueCandidate::getEventId)).toList()) {
            if (events.lockScheduleEvent(candidate.getEventId()).isEmpty()) {
                continue;
            }
            Optional<EventReminderEntity> current = reminders.findCurrentDue(
                    candidate.getId(), candidate.getEventId(), now);
            if (current.isEmpty()) {
                continue;
            }
            EventReminderEntity reminder = current.get();
            Optional<EventEntity> event = events.findAnyById(reminder.getEventId());
            if (event.isEmpty() || event.get().isCancelled()) {
                reminders.delete(reminder);
                discarded++;
                continue;
            }
            domainEvents.publish(new EventEvents.EventReminderDue(Uuid7.generate(),
                    reminder.getEventId(), reminder.getUserId(), reminder.getLeadMinutes(),
                    event.get().getStartsAt(), now));
            reminder.markSent(now);
            fired++;
        }

        log.info("Event reminders: {} fired, {} discarded for cancelled or missing events",
                fired, discarded);
    }

    /**
     * Moves finished events to {@code COMPLETED}.
     *
     * <p>One transaction per batch rather than per event: the batch is bounded and each row is one write, so a
     * batch transaction is short. Each write repeats the current due/state predicates, so a concurrently
     * rescheduled or cancelled event is not completed using a stale managed snapshot.
     *
     * <p>The transaction is opened by {@link #run} through {@link #passTransaction}, not by an annotation here —
     * see the field's comment.
     */
    public void completeFinishedEvents() {
        Instant now = clock.instant();
        List<UUID> finished = events.findCompletable(now, COMPLETION_BATCH);
        if (finished.isEmpty()) {
            return;
        }
        int completed = 0;
        // Same deterministic event order as the reminder worker; update only state, never stale fields.
        for (UUID id : finished.stream().sorted().toList()) {
            completed += events.completeIfDue(id, now);
        }
        log.info("Marked {} event(s) complete", completed);
    }
}
