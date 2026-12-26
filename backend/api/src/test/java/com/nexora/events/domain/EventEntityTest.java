package com.nexora.events.domain;

import com.nexora.events.api.EventState;
import com.nexora.events.api.EventVisibility;
import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link EventEntity} construction, coordinate rounding and the change-detection contract.
 *
 * <p>Two groups matter more than the rest. The coordinate rounding is a genuine safety control — an event is the one
 * object in the product where a precise coordinate is both natural to send and a real risk, because "where I will be
 * at 8pm on Friday" is the most sensitive thing a social product can publish about somebody. And the boolean returns
 * on {@code reschedule}/{@code relocate} decide whether every attendee gets a notification, so a mutator that
 * reported a change when nothing changed would make event notifications the first thing users mute.
 */
@DisplayName("EventEntity")
class EventEntityTest {

    private static final Instant NOW = Instant.parse("2026-03-01T12:00:00Z");
    private static final Instant STARTS = NOW.plus(Duration.ofDays(7));
    private static final UUID HOST = Uuid7.generate();

    private static EventEntity inPerson() {
        return EventEntity.create(Uuid7.generate(), HOST, null, null, "Design review", null,
                EventVisibility.PUBLIC, STARTS, STARTS.plus(Duration.ofHours(2)), "Asia/Kolkata",
                false, null, "Indiranagar", 12.9784567, 77.6408123, NOW);
    }

    @Nested
    @DisplayName("coordinate rounding")
    class Coordinates {

        @Test
        @DisplayName("rounds to three decimal places, about 110 m")
        void roundsToNeighbourhood() {
            EventEntity event = inPerson();
            assertThat(event.getLocationLat()).isEqualTo(12.978);
            assertThat(event.getLocationLon()).isEqualTo(77.641);
        }

        @Test
        @DisplayName("uses HALF_EVEN, so repeated writes do not drift and there is no directional bias")
        void roundingIsUnbiased() {
            // A systematic bias would move every pin the same way, which over a city is visible. HALF_EVEN also means
            // rounding an already-rounded value is a no-op, so an edit that does not touch the venue does not report
            // a change.
            assertThat(EventEntity.roundCoordinate(12.9785)).isEqualByComparingTo(BigDecimal.valueOf(12.978));
            assertThat(EventEntity.roundCoordinate(12.9775)).isEqualByComparingTo(BigDecimal.valueOf(12.978));
            assertThat(EventEntity.roundCoordinate(12.978)).isEqualByComparingTo(BigDecimal.valueOf(12.978));
        }

        @Test
        @DisplayName("refuses nothing and returns null for absent or nonsensical input")
        void degradesToNull() {
            assertThat(EventEntity.roundCoordinate(null)).isNull();
            assertThat(EventEntity.roundCoordinate(Double.NaN)).isNull();
            assertThat(EventEntity.roundCoordinate(Double.POSITIVE_INFINITY)).isNull();
        }
    }

    @Nested
    @DisplayName("construction")
    class Construction {

        @Test
        @DisplayName("an online event needs a join link")
        void onlineNeedsALink() {
            assertThatThrownBy(() -> EventEntity.create(Uuid7.generate(), HOST, null, null, "Call",
                    null, EventVisibility.PUBLIC, STARTS, null, "UTC", true, null, null, null, null,
                    NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("join link");
        }

        @Test
        @DisplayName("a COMMUNITY event needs a community")
        void communityVisibilityNeedsAContainer() {
            assertThatThrownBy(() -> EventEntity.create(Uuid7.generate(), HOST, null, null, "Meetup",
                    null, EventVisibility.COMMUNITY, STARTS, null, "UTC", false, null, null, null,
                    null, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("community");
        }

        @Test
        @DisplayName("an end before the start is refused")
        void endMustFollowStart() {
            assertThatThrownBy(() -> EventEntity.create(Uuid7.generate(), HOST, null, null, "Talk",
                    null, EventVisibility.PUBLIC, STARTS, STARTS.minusSeconds(1), "UTC", false, null,
                    null, null, null, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("end");
        }

        @Test
        @DisplayName("an unknown timezone is refused, rather than silently becoming UTC")
        void timezoneIsValidated() {
            assertThat(EventEntity.isValidZone("Asia/Kolkata")).isTrue();
            assertThat(EventEntity.isValidZone("Mars/Olympus")).isFalse();
            assertThat(EventEntity.isValidZone(null)).isFalse();
            assertThatThrownBy(() -> EventEntity.create(Uuid7.generate(), HOST, null, null, "Talk",
                    null, EventVisibility.PUBLIC, STARTS, null, "Mars/Olympus", false, null, null,
                    null, null, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("timezone");
        }

        @Test
        @DisplayName("starts SCHEDULED")
        void startsScheduled() {
            assertThat(inPerson().getState()).isEqualTo(EventState.SCHEDULED);
            assertThat(inPerson().isCancelled()).isFalse();
        }
    }

    @Test
    void onlyAbsoluteWebJoinLinksAreAcceptedAndNormalized() {
        for (String invalid : java.util.List.of("relative/path", "mailto:fixture@example.invalid",
                "https://", "https://fixture:placeholder@example.invalid/join")) {
            assertThatThrownBy(() -> EventEntity.create(Uuid7.generate(),HOST,null,null,"Call",null,
                    EventVisibility.PUBLIC,STARTS,null,"UTC",true,invalid,null,null,null,NOW))
                    .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("join link");
            assertThatThrownBy(() -> inPerson().relocate(true,invalid,null,null,null))
                    .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("join link");
        }
        var event = EventEntity.create(Uuid7.generate(),HOST,null,null,"Call",null,EventVisibility.PUBLIC,
                STARTS,null,"UTC",true,"  HTTPS://example.invalid/join?token=fixture  ",null,null,null,NOW);
        assertThat(event.getOnlineUrl()).isEqualTo("HTTPS://example.invalid/join?token=fixture");
        assertThat(event.relocate(true," HTTPS://example.invalid/join?token=fixture ",null,null,null)).isFalse();
        assertThat(EventEntity.isSafeOnlineUrl("http://example.invalid/meeting")).isTrue();
    }

    @Nested
    @DisplayName("change detection")
    class ChangeDetection {

        @Test
        @DisplayName("reschedule reports false when the start did not move")
        void unchangedStartReportsNoChange() {
            // A host who reopened the form and saved it unchanged must not notify everybody.
            EventEntity event = inPerson();
            boolean changed = event.reschedule(STARTS, STARTS.plus(Duration.ofHours(2)),
                    "Asia/Kolkata");
            assertThat(changed).isFalse();
        }

        @Test
        @DisplayName("reschedule reports true when the start moves")
        void movedStartReportsChange() {
            EventEntity event = inPerson();
            assertThat(event.reschedule(STARTS.plus(Duration.ofHours(3)), null, null)).isTrue();
            assertThat(event.getStartsAt()).isEqualTo(STARTS.plus(Duration.ofHours(3)));
        }

        @Test
        @DisplayName("relocate reports false when the venue is byte-identical after rounding")
        void unchangedVenueReportsNoChange() {
            EventEntity event = inPerson();
            // A different input that rounds to the same stored value is not a move. Without HALF_EVEN's idempotence
            // this would report a change and notify every attendee.
            assertThat(event.relocate(false, null, "Indiranagar", 12.9784999, 77.6408999)).isFalse();
        }

        @Test
        @DisplayName("relocate reports true when the venue changes, and when it goes online")
        void movedVenueReportsChange() {
            EventEntity event = inPerson();
            assertThat(event.relocate(false, null, "Koramangala", 12.9352, 77.6245)).isTrue();

            EventEntity again = inPerson();
            assertThat(again.relocate(true, "https://example.test/call", null, null, null)).isTrue();
            assertThat(again.isOnline()).isTrue();
            assertThat(again.getOnlineUrl()).isEqualTo("https://example.test/call");
            assertThat(again.getLocationLat()).isNull();
        }

        @Test
        @DisplayName("going offline clears the join link, so a stale link cannot be served")
        void goingOfflineClearsTheLink() {
            EventEntity event = EventEntity.create(Uuid7.generate(), HOST, null, null, "Call", null,
                    EventVisibility.PUBLIC, STARTS, null, "UTC", true, "https://example.test/a",
                    null, null, null, NOW);
            event.relocate(false, null, "Office", null, null);
            assertThat(event.getOnlineUrl()).isNull();
        }
    }

    @Nested
    @DisplayName("cancellation and completion")
    class Lifecycle {

        @Test
        @DisplayName("a cancellation needs a reason attendees can read")
        void cancellationNeedsAReason() {
            assertThatThrownBy(() -> inPerson().cancel("  "))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("reason");
        }

        @Test
        @DisplayName("cancelling keeps the event readable, with its reason")
        void cancellingIsNotDeleting() {
            EventEntity event = inPerson();
            event.cancel("The venue flooded.");
            assertThat(event.getState()).isEqualTo(EventState.CANCELLED);
            assertThat(event.getCancelReason()).isEqualTo("The venue flooded.");
        }

        @Test
        @DisplayName("complete only moves a SCHEDULED event, so a cancellation is never overwritten")
        void completeDoesNotOverwriteCancellation() {
            EventEntity cancelled = inPerson();
            cancelled.cancel("Called off.");
            cancelled.complete();
            assertThat(cancelled.getState()).isEqualTo(EventState.CANCELLED);

            EventEntity scheduled = inPerson();
            scheduled.complete();
            assertThat(scheduled.getState()).isEqualTo(EventState.COMPLETED);
        }

        @Test
        @DisplayName("hasFinished treats an event with no end as finishing when it starts")
        void noEndMeansFinishesAtStart() {
            EventEntity open = EventEntity.create(Uuid7.generate(), HOST, null, null, "Announcement",
                    null, EventVisibility.PUBLIC, STARTS, null, "UTC", false, null, null, null, null,
                    NOW);
            assertThat(open.hasFinished(STARTS.minusSeconds(1))).isFalse();
            assertThat(open.hasFinished(STARTS.plusSeconds(1))).isTrue();
        }

        @Test
        @DisplayName("setCounts sets rather than adjusts, and never goes negative")
        void countsAreSetFromSource() {
            EventEntity event = inPerson();
            event.setCounts(12, 30);
            event.setCounts(12, 30);
            assertThat(event.getGoingCount()).isEqualTo(12);
            assertThat(event.getInterestedCount()).isEqualTo(30);

            event.setCounts(-5, -1);
            assertThat(event.getGoingCount()).isZero();
            assertThat(event.getInterestedCount()).isZero();
        }
    }

    @Nested
    @DisplayName("reminders")
    class Reminders {

        @Test
        @DisplayName("only the catalogued lead times are accepted")
        void leadTimesAreClosed() {
            assertThat(EventReminderEntity.ALLOWED_LEAD_MINUTES)
                    .containsExactly(0, 15, 60, 1_440);
            assertThatThrownBy(() -> EventReminderEntity.of(Uuid7.generate(), Uuid7.generate(),
                    HOST, 7, STARTS))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("lead");
        }

        @Test
        @DisplayName("due_at is start minus the lead, stored rather than derived")
        void dueAtIsStored() {
            EventReminderEntity reminder = EventReminderEntity.of(Uuid7.generate(),
                    Uuid7.generate(), HOST, 60, STARTS);
            assertThat(reminder.getDueAt()).isEqualTo(STARTS.minus(Duration.ofHours(1)));
        }

        @Test
        @DisplayName("rescheduling clears sent_at, so a moved event reminds again")
        void reschedulingClearsSent() {
            // The cost is that somebody reminded about the old date is reminded about the new one, which is correct.
            // Leaving sent_at set would make the moved event's reminder silently skipped.
            EventReminderEntity reminder = EventReminderEntity.of(Uuid7.generate(),
                    Uuid7.generate(), HOST, 60, STARTS);
            reminder.markSent(NOW);
            assertThat(reminder.isSent()).isTrue();

            reminder.rescheduleFor(STARTS.plus(Duration.ofDays(3)));
            assertThat(reminder.isSent()).isFalse();
            assertThat(reminder.getDueAt())
                    .isEqualTo(STARTS.plus(Duration.ofDays(3)).minus(Duration.ofHours(1)));
        }

        @Test
        @DisplayName("markSent is idempotent, because the worker is at-least-once")
        void markSentIsIdempotent() {
            EventReminderEntity reminder = EventReminderEntity.of(Uuid7.generate(),
                    Uuid7.generate(), HOST, 15, STARTS);
            reminder.markSent(NOW);
            Instant first = reminder.getSentAt();
            reminder.markSent(NOW.plusSeconds(120));
            assertThat(reminder.getSentAt()).isEqualTo(first);
        }
    }

    @Nested
    @DisplayName("toString")
    class Logging {

        @Test
        @DisplayName("never prints the title, the venue or the join link")
        void sensitiveFieldsAreNotLogged() {
            EventEntity event = EventEntity.create(Uuid7.generate(), HOST, null, null,
                    "Secret party", "at my flat", EventVisibility.PRIVATE, STARTS, null, "UTC",
                    true, "https://example.test/secret", "12 Elm Street", null, null, NOW);
            String printed = event.toString();
            assertThat(printed).doesNotContain("Secret party");
            assertThat(printed).doesNotContain("12 Elm Street");
            assertThat(printed).doesNotContain("secret");
        }
    }
}
