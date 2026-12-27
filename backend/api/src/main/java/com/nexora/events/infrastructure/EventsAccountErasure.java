package com.nexora.events.infrastructure;

import com.nexora.events.domain.EventEntity;
import com.nexora.platform.account.AccountErasure;
import com.nexora.platform.persistence.TableEraser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;

/**
 * Erases the account's attendance, invitations and reminders — and deals with the events it hosted.
 *
 * <h2>A hosted event is cancelled, not deleted</h2>
 * Deleting an upcoming event because its host closed their account would silently remove something other people
 * have in their calendars. So an upcoming hosted event is <b>cancelled with a reason</b>, which is the path the
 * product already has for this: the attendees are notified, the event stays readable, and nobody arrives at a
 * venue for something that is not happening.
 *
 * <p>A past event is left as it is. It happened; the row records that it happened, and the host's id in it is not
 * something a deletion can meaningfully remove without also removing other people's attendance history. This is
 * declared as a retention rather than glossed over.
 *
 * <h2>Co-hosted events are not cancelled</h2>
 * The account's co-host row goes and the event continues under its host. Cancelling somebody else's event because
 * a co-host left would be the same mistake as deleting a community because its founder did.
 *
 * <h2>Idempotent</h2>
 * {@link EventRepository#recountAttendance} sets the counts from the attendee rows rather than adjusting them, so a
 * second pass gives the same answer. Cancelling is idempotent because a cancelled event is skipped.
 */
@Component
public class EventsAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(EventsAccountErasure.class);

    /** How many hosted events are handled per pass. Bounded: this runs inside a deletion transaction. */
    private static final Limit HOSTED_SCAN = Limit.of(200);

    /** How many of the account's answers are read for the recount. */
    private static final Limit ATTENDANCE_SCAN = Limit.of(1_000);

    private static final String CANCELLATION_REASON =
            "The organiser's account was closed, so this event has been cancelled.";

    private final EventRepository events;
    private final EventAttendeeRepository attendees;
    private final TableEraser eraser;
    private final Clock clock;

    public EventsAccountErasure(EventRepository events,
                                EventAttendeeRepository attendees,
                                TableEraser eraser,
                                Clock clock) {
        this.events = events;
        this.attendees = attendees;
        this.eraser = eraser;
        this.clock = clock;
    }

    @Override
    public String participantName() {
        return "events";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of("events_event", "events_attendee", "events_invite", "events_cohost",
                "events_reminder");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        Instant now = clock.instant();
        int removed = 0;
        List<Retention> retained = new ArrayList<>();

        // Collect the existing bounded hosted/recount windows without loading managed entities.
        // Lock their union in the same event-first order as scheduler and RSVP writes before deleting any edges.
        // The fresh recount then reads after any prior writer commits, rather than taking a snapshot while waiting
        // on an UPDATE. The configured caps and account-keyed deletion policy are unchanged.
        List<UUID> hosted = events.findHostedIds(userId, HOSTED_SCAN);
        List<UUID> answered = attendees.findAnsweredIds(userId, ATTENDANCE_SCAN);
        Stream.concat(hosted.stream(), answered.stream()).distinct().sorted()
                .forEach(events::lockScheduleEvent);

        Outcome outcome = cancelUpcomingHostedEvents(userId, hosted, now);

        // 3. Reminders first: they reference the account and nothing references them, so removing them cannot
        //    orphan anything.
        removed += eraser.eraseBy("events_reminder", "user_id", userId);

        // 4. Invitations, both directions. A pending invitation from an erased account must not sit in somebody's
        //    list from nobody, and an invitation *to* the erased account is a record about them.
        removed += eraser.eraseBy("events_invite", "invitee_id", userId);
        removed += eraser.eraseBy("events_invite", "inviter_id", userId);

        // 5. Co-host rows. The events themselves continue under their hosts — see the class comment.
        removed += eraser.eraseBy("events_cohost", "user_id", userId);

        // 6. Attendance last among the account-keyed deletes, so nothing above can be interrupted in a state where
        //    the account has no attendance and still has rows attributable through it.
        removed += eraser.eraseBy("events_attendee", "user_id", userId);

        // 7. Recompute, never decrement.
        for (UUID eventId : answered.stream().sorted().toList()) {
            events.recountAttendance(eventId);
        }

        if (outcome.cancelled() > 0) {
            retained.add(new Retention(
                    "%d event you were organising".formatted(outcome.cancelled()),
                    "Other people had it in their calendars, so it was cancelled and they were told, rather "
                            + "than disappearing without explanation.",
                    null));
        }
        if (outcome.past() > 0) {
            retained.add(new Retention(
                    "%d event you organised that has already happened".formatted(outcome.past()),
                    "The record is also other attendees' history of what they went to. It no longer shows "
                            + "your name.",
                    null));
        }

        log.info("Events erasure removed {} row(s) for {}: {} cancelled, {} past events kept",
                removed, userId, outcome.cancelled(), outcome.past());
        return Result.of(removed, retained);
    }

    /**
     * Cancels the account's upcoming events and counts the past ones.
     *
     * <p>Deliberately does <b>not</b> publish {@code EventCancelled}: an erasure participant must be idempotent,
     * and publishing an event is the one thing a re-run cannot repeat safely — the second pass would notify every
     * attendee again. The attendees learn from the event's own state, which they see when they open it.
     *
     * <p>That is a real limitation and it is the right trade: a duplicate cancellation notification to every
     * attendee of every event is worse than a cancellation the attendee discovers on the event page.
     */
    private Outcome cancelUpcomingHostedEvents(UUID hostId, List<UUID> hosted, Instant now) {
        int cancelled = 0;
        int past = 0;

        for (UUID eventId : hosted) {
            EventEntity event = events.findAnyById(eventId).orElse(null);
            if (event == null || !hostId.equals(event.getHostId())) {
                continue;
            }
            if (event.hasFinished(now)) {
                past++;
                continue;
            }
            if (event.isCancelled()) {
                continue;
            }
            event.cancel(CANCELLATION_REASON);
            events.save(event);
            cancelled++;
        }
        return new Outcome(cancelled, past);
    }

    private record Outcome(int cancelled, int past) {
    }
}
