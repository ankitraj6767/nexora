package com.nexora.events.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventView;
import com.nexora.events.api.EventVisibility;
import com.nexora.events.infrastructure.EventAttendeeRepository;
import com.nexora.events.infrastructure.EventCohostRepository;
import com.nexora.events.infrastructure.EventInviteRepository;
import com.nexora.events.infrastructure.EventReminderRepository;
import com.nexora.events.infrastructure.EventRepository;
import com.nexora.events.infrastructure.EventMutationStore;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Limit;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class EventCursorPrivacyTest {

    @Test
    void fullyWithheldBoundedScanStopsWithoutPublishingEvenOneCandidateBoundary() {
        Instant now = Instant.parse("2026-12-25T10:00:00Z");
        Clock clock = Clock.fixed(now, ZoneOffset.UTC);
        NexoraPrincipal viewer = new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");

        EventRepository events = mock(EventRepository.class);
        EventGate gate = mock(EventGate.class);
        EventProjector projector = mock(EventProjector.class);
        UUID hiddenHost = UUID.randomUUID();
        List<EventEntity> candidates = IntStream.range(0, 50).mapToObj(i -> EventEntity.create(
                UUID.randomUUID(), hiddenHost, null, null, "Synthetic hidden event", null, EventVisibility.PUBLIC,
                now.plusSeconds(i + 1), null, "UTC", false, null, null, null, null, now)).toList();
        when(events.findUpcoming(eq(now), any(), any(), eq(Limit.of(50)))).thenReturn(candidates);
        when(gate.visible(eq(viewer), any())).thenReturn(List.of());
        when(projector.projectAll(viewer, List.of(), now)).thenReturn(List.of());

        EventService service = new EventService(events, mock(EventAttendeeRepository.class),
                mock(EventInviteRepository.class), mock(EventCohostRepository.class),
                mock(EventReminderRepository.class), gate, projector, mock(CommunityAccess.class),
                mock(PrivacyDecisionService.class), mock(MediaAccess.class), mock(RateLimiter.class),
                mock(DomainEventPublisher.class), new SignedCursor(PropertiesFixture.defaults(), clock),
                PropertiesFixture.defaults(), clock, mock(EventMutationStore.class));

        Page<EventView> result = service.discover(viewer, 1, null);
        assertThat(result.items()).isEmpty();
        assertThat(result.nextCursor()).isNull();
        assertThat(result.totalCount()).isNull();
        verify(events, times(20)).findUpcoming(eq(now), any(), any(), eq(Limit.of(50)));
    }
}
