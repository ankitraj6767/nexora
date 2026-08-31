package com.nexora.events.api;

import com.nexora.privacy.api.Audience;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The {@link EventVisibility} → {@link Audience} mapping.
 *
 * <p>Worth testing exhaustively because two of the six values are <b>not</b> audiences, and getting either wrong
 * produces the same failure: an event that reads as {@code PUBLIC} on the audience stage while its container or its
 * invite list says otherwise — a private gathering with a world-readable address.
 */
@DisplayName("EventVisibility")
class EventVisibilityTest {

    @Nested
    @DisplayName("audience mapping")
    class Mapping {

        @Test
        @DisplayName("COMMUNITY maps to PUBLIC, because the container is what narrows it")
        void communityMapsToPublic() {
            // Not a mistake and not laziness. A community event is readable by anybody the community admits, and by
            // nobody else. If this mapped to FOLLOWERS the audience stage would narrow it a second time, so a member
            // who does not follow the host would be refused an event posted to their own community.
            assertThat(EventVisibility.COMMUNITY.toAudience()).isEqualTo(Audience.PUBLIC);
            assertThat(EventVisibility.COMMUNITY.requiresCommunity()).isTrue();
        }

        @Test
        @DisplayName("PRIVATE maps to CUSTOM, with the invite list as the member source")
        void privateMapsToCustom() {
            assertThat(EventVisibility.PRIVATE.toAudience()).isEqualTo(Audience.CUSTOM);
            assertThat(EventVisibility.PRIVATE.invitesAreTheAudience()).isTrue();
        }

        @Test
        @DisplayName("the four relational values map one-to-one")
        void relationalValuesMapDirectly() {
            assertThat(EventVisibility.PUBLIC.toAudience()).isEqualTo(Audience.PUBLIC);
            assertThat(EventVisibility.FOLLOWERS.toAudience()).isEqualTo(Audience.FOLLOWERS);
            assertThat(EventVisibility.FRIENDS.toAudience()).isEqualTo(Audience.FRIENDS);
            assertThat(EventVisibility.CLOSE_FRIENDS.toAudience()).isEqualTo(Audience.CLOSE_FRIENDS);
        }

        @ParameterizedTest
        @EnumSource(EventVisibility.class)
        @DisplayName("every value maps to something, so no visibility can reach the gate as null")
        void everyValueMaps(EventVisibility visibility) {
            // A null audience is denied by the evaluator's AUDIENCE_MISSING branch, which is safe — but it would mean
            // the event was unreachable rather than gated, and the symptom would be "my event disappeared".
            assertThat(visibility.toAudience()).isNotNull();
        }
    }

    @Nested
    @DisplayName("the two extra questions")
    class ExtraQuestions {

        @ParameterizedTest
        @EnumSource(value = EventVisibility.class,
                names = {"PUBLIC", "FOLLOWERS", "FRIENDS", "CLOSE_FRIENDS", "PRIVATE"})
        @DisplayName("only COMMUNITY requires a community")
        void onlyCommunityRequiresOne(EventVisibility visibility) {
            assertThat(visibility.requiresCommunity()).isFalse();
        }

        @ParameterizedTest
        @EnumSource(value = EventVisibility.class,
                names = {"PUBLIC", "FOLLOWERS", "FRIENDS", "CLOSE_FRIENDS", "COMMUNITY"})
        @DisplayName("only PRIVATE treats the invite list as the audience")
        void onlyPrivateUsesInvites(EventVisibility visibility) {
            assertThat(visibility.invitesAreTheAudience()).isFalse();
        }

        @Test
        @DisplayName("only PUBLIC is discoverable, so nothing else can reach a discovery surface")
        void onlyPublicIsDiscoverable() {
            assertThat(EventVisibility.PUBLIC.isDiscoverable()).isTrue();
            for (EventVisibility visibility : EventVisibility.values()) {
                if (visibility != EventVisibility.PUBLIC) {
                    assertThat(visibility.isDiscoverable())
                            .as("%s must not be discoverable", visibility)
                            .isFalse();
                }
            }
        }
    }

    @Nested
    @DisplayName("RsvpStatus")
    class Rsvp {

        @Test
        @DisplayName("NOT_GOING counts towards neither total and wants no reminders")
        void declineIsInert() {
            // The whole reason an explicit decline is stored rather than the row being deleted: without it the
            // reminder scheduler cannot tell a decline from an unanswered invitation, so it would keep nudging
            // somebody who has already said no.
            assertThat(RsvpStatus.NOT_GOING.countsAsGoing()).isFalse();
            assertThat(RsvpStatus.NOT_GOING.countsAsInterested()).isFalse();
            assertThat(RsvpStatus.NOT_GOING.wantsReminders()).isFalse();
        }

        @Test
        @DisplayName("GOING and INTERESTED are counted separately and both want reminders")
        void attendanceIsCountedSeparately() {
            assertThat(RsvpStatus.GOING.countsAsGoing()).isTrue();
            assertThat(RsvpStatus.GOING.countsAsInterested()).isFalse();
            assertThat(RsvpStatus.INTERESTED.countsAsInterested()).isTrue();
            assertThat(RsvpStatus.INTERESTED.countsAsGoing()).isFalse();
            assertThat(RsvpStatus.GOING.wantsReminders()).isTrue();
            assertThat(RsvpStatus.INTERESTED.wantsReminders()).isTrue();
        }
    }

    @Nested
    @DisplayName("EventState")
    class States {

        @Test
        @DisplayName("only SCHEDULED accepts attendance, so a cancelled event refuses an RSVP")
        void onlyScheduledAcceptsAttendance() {
            assertThat(EventState.SCHEDULED.acceptsAttendance()).isTrue();
            assertThat(EventState.CANCELLED.acceptsAttendance()).isFalse();
            assertThat(EventState.COMPLETED.acceptsAttendance()).isFalse();
        }

        @Test
        @DisplayName("only SCHEDULED is upcoming")
        void onlyScheduledIsUpcoming() {
            assertThat(EventState.SCHEDULED.isUpcoming()).isTrue();
            assertThat(EventState.CANCELLED.isUpcoming()).isFalse();
            assertThat(EventState.COMPLETED.isUpcoming()).isFalse();
        }
    }
}
