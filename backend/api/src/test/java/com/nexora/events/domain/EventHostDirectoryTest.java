package com.nexora.events.domain;

import com.nexora.events.infrastructure.EventCohostRepository;
import com.nexora.events.infrastructure.EventRepository;
import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.data.domain.Limit;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** {@code EventHosts}: the audience of an {@code EVENT_DISCUSSION} notification — host first, then co-hosts. */
@DisplayName("EventHostDirectory")
class EventHostDirectoryTest {

    private final EventRepository events = Mockito.mock(EventRepository.class);
    private final EventCohostRepository cohosts = Mockito.mock(EventCohostRepository.class);
    private final EventHostDirectory directory = new EventHostDirectory(events, cohosts);

    private final UUID eventId = Uuid7.generate();
    private final UUID host = Uuid7.generate();

    private void eventHostedBy(UUID hostId) {
        EventEntity event = Mockito.mock(EventEntity.class);
        when(event.getHostId()).thenReturn(hostId);
        when(events.findAnyById(eventId)).thenReturn(Optional.of(event));
    }

    @Test
    @DisplayName("the host first, then co-hosts in the order they were added, bounded by MAX_COHOSTS")
    void hostThenCohosts() {
        UUID first = Uuid7.generate();
        UUID second = Uuid7.generate();
        eventHostedBy(host);
        when(cohosts.findCohostIds(eq(eventId), any(Limit.class))).thenReturn(List.of(first, second));

        assertThat(directory.hostAndCohostIds(eventId)).containsExactly(host, first, second);
        verify(cohosts).findCohostIds(eventId, Limit.of(EventService.MAX_COHOSTS));
    }

    @Test
    @DisplayName("a host also listed as a co-host appears once")
    void deduplicated() {
        UUID cohost = Uuid7.generate();
        eventHostedBy(host);
        when(cohosts.findCohostIds(eq(eventId), any(Limit.class))).thenReturn(List.of(host, cohost));

        assertThat(directory.hostAndCohostIds(eventId)).containsExactly(host, cohost);
    }

    @Test
    @DisplayName("an unknown event, or no id, has nobody to tell")
    void unknown() {
        when(events.findAnyById(eventId)).thenReturn(Optional.empty());

        assertThat(directory.hostAndCohostIds(eventId)).isEmpty();
        assertThat(directory.hostAndCohostIds(null)).isEmpty();
        verifyNoInteractions(cohosts);
    }
}
