package com.nexora.events.domain;

import com.nexora.events.api.EventDiscussionStanding;
import com.nexora.events.api.RsvpStatus;
import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The write rule for an event's discussion thread, given a viewer who can already see the event. Visibility itself
 * is {@link EventGate}'s and is covered where it is decided.
 */
@DisplayName("EventDiscussionGate: who may post in an event's discussion")
class EventDiscussionGateTest {

    private static final UUID VIEWER = Uuid7.generate();

    @Test
    @DisplayName("a signed-out reader of a visible event may read, never post")
    void anonymousReads() {
        assertThat(EventDiscussionGate.decide(null, false, false, false, null))
                .isEqualTo(EventDiscussionStanding.READ);
    }

    @Test
    @DisplayName("the host or a co-host manages, including after cancelling")
    void managersManage() {
        assertThat(EventDiscussionGate.decide(VIEWER, true, false, false, null))
                .isEqualTo(EventDiscussionStanding.MANAGE);
        assertThat(EventDiscussionGate.decide(VIEWER, true, true, false, null))
                .isEqualTo(EventDiscussionStanding.MANAGE);
    }

    @Test
    @DisplayName("an invited guest may post even before answering")
    void inviteeMayPost() {
        assertThat(EventDiscussionGate.decide(VIEWER, false, false, true, null))
                .isEqualTo(EventDiscussionStanding.POST);
    }

    @ParameterizedTest
    @EnumSource(value = RsvpStatus.class, names = {"GOING", "INTERESTED"})
    @DisplayName("going or interested may post")
    void stakeholdersMayPost(RsvpStatus status) {
        assertThat(EventDiscussionGate.decide(VIEWER, false, false, false, status))
                .isEqualTo(EventDiscussionStanding.POST);
    }

    @Test
    @DisplayName("a declined guest, or somebody who only found the event, may read but not post")
    void noStakeReads() {
        assertThat(EventDiscussionGate.decide(VIEWER, false, false, false, RsvpStatus.NOT_GOING))
                .isEqualTo(EventDiscussionStanding.READ);
        assertThat(EventDiscussionGate.decide(VIEWER, false, false, false, null))
                .isEqualTo(EventDiscussionStanding.READ);
    }

    @Test
    @DisplayName("a cancelled event stops taking entries from everybody but the hosts")
    void cancelledClosesTheThread() {
        assertThat(EventDiscussionGate.decide(VIEWER, false, true, true, RsvpStatus.GOING))
                .isEqualTo(EventDiscussionStanding.READ);
    }

    @Test
    @DisplayName("standing predicates line up with the rule")
    void predicates() {
        assertThat(EventDiscussionStanding.HIDDEN.canRead()).isFalse();
        assertThat(EventDiscussionStanding.READ.canRead()).isTrue();
        assertThat(EventDiscussionStanding.READ.canPost()).isFalse();
        assertThat(EventDiscussionStanding.POST.canPost()).isTrue();
        assertThat(EventDiscussionStanding.POST.canManage()).isFalse();
        assertThat(EventDiscussionStanding.MANAGE.canPost()).isTrue();
        assertThat(EventDiscussionStanding.MANAGE.canManage()).isTrue();
    }
}
