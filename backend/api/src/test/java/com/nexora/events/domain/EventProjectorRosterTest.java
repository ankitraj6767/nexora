package com.nexora.events.domain;

import com.nexora.events.api.EventAttendeeView;
import com.nexora.events.api.RsvpStatus;
import com.nexora.events.infrastructure.EventAttendeeRepository;
import com.nexora.events.infrastructure.EventCohostRepository;
import com.nexora.events.infrastructure.EventInviteRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.profiles.api.ProfileSummary;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("EventProjector attendee invitations")
class EventProjectorRosterTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    private final EventCohostRepository cohosts = Mockito.mock(EventCohostRepository.class);
    private final EventAttendeeRepository attendees = Mockito.mock(EventAttendeeRepository.class);
    private final EventInviteRepository invites = Mockito.mock(EventInviteRepository.class);
    private final ProfileSummaries profiles = Mockito.mock(ProfileSummaries.class);
    private final NexoraPrincipal viewer = new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(),
            Set.of(Role.USER), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
            NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
            Set.of("pwd"), null, null, "en-IN", "IN");
    private final EventProjector projector = new EventProjector(cohosts, attendees, invites, profiles);
    private final UUID eventId = UUID.randomUUID();

    @Test
    @DisplayName("lookup matches the visible attendee page rather than an event-wide invitation ceiling")
    void invitationsAreScopedToVisibleAttendees() {
        UUID uninvited = UUID.randomUUID();
        UUID hidden = UUID.randomUUID();
        UUID invited = UUID.randomUUID();

        // The attendee may be outside any event-wide invitation cap. The query needs only the
        // actual attendee IDs on this page, and must not return a gated profile as a roster row.
        List<EventAttendeeEntity> rows = List.of(
                EventAttendeeEntity.of(eventId, uninvited, RsvpStatus.GOING, NOW),
                EventAttendeeEntity.of(eventId, hidden, RsvpStatus.GOING, NOW),
                EventAttendeeEntity.of(eventId, invited, RsvpStatus.INTERESTED, NOW));
        when(profiles.summariesOf(viewer, Set.of(uninvited, hidden, invited))).thenReturn(Map.of(
                uninvited, new ProfileSummary(uninvited, "ordinary", "Ordinary", null, false),
                invited, new ProfileSummary(invited, "invited", "Invited", null, false)));
        when(invites.findInviteeIdsAmong(eventId, Set.of(uninvited, invited))).thenReturn(List.of(invited));

        List<EventAttendeeView> result = projector.projectRoster(viewer, eventId, rows);

        assertThat(result).extracting(EventAttendeeView::userId).containsExactly(uninvited, invited);
        assertThat(result).extracting(EventAttendeeView::invited).containsExactly(false, true);
        assertThat(result).extracting(EventAttendeeView::status)
                .containsExactly(RsvpStatus.GOING, RsvpStatus.INTERESTED);
        verify(invites).findInviteeIdsAmong(eventId, Set.of(uninvited, invited));
    }

    @Test
    @DisplayName("empty or fully withheld roster pages never query the invitation table")
    void noVisibleAttendees() {
        UUID hidden = UUID.randomUUID();
        when(profiles.summariesOf(viewer, Set.of(hidden))).thenReturn(Map.of());

        assertThat(projector.projectRoster(viewer, eventId, List.of())).isEmpty();
        assertThat(projector.projectRoster(viewer, eventId, List.of(
                EventAttendeeEntity.of(eventId, hidden, RsvpStatus.GOING, NOW)))).isEmpty();
        verifyNoInteractions(invites);
    }
}
