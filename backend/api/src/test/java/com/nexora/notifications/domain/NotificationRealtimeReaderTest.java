package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.socialgraph.api.SocialGraph;
import org.junit.jupiter.api.Test;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class NotificationRealtimeReaderTest {
    private final UUID owner = UUID.randomUUID(), actor = UUID.randomUUID();
    private final NotificationRepository repository = mock(NotificationRepository.class);
    private final SocialGraph graph = mock(SocialGraph.class);
    private final NotificationUnreadCounter counter = mock(NotificationUnreadCounter.class);
    private final NotificationRealtimeReader reader = new NotificationRealtimeReader(repository, graph, counter);

    @Test void blockedAndForeignRowsCannotBecomeRealtimeReceipts() {
        var blocked = note(owner, actor, NotificationCategory.FOLLOW);
        when(repository.findOwned(blocked.getId(), owner)).thenReturn(Optional.of(blocked));
        when(graph.blockedEitherWay(owner, actor)).thenReturn(true);
        assertThat(reader.receipt(owner, blocked.getId())).isEmpty();
        var foreign = note(UUID.randomUUID(), actor, NotificationCategory.FOLLOW);
        when(repository.findOwned(foreign.getId(), owner)).thenReturn(Optional.of(foreign));
        assertThat(reader.receipt(owner, foreign.getId())).isEmpty();
        verifyNoInteractions(counter);
    }

    @Test void receiptUsesFreshCountNotBrokerSnapshot() {
        var visible = note(owner, actor, NotificationCategory.FOLLOW);
        when(repository.findOwned(visible.getId(), owner)).thenReturn(Optional.of(visible));
        when(counter.fresh(owner)).thenReturn(7L);
        var receipt = reader.receipt(owner, visible.getId()).orElseThrow();
        assertThat(receipt.id()).isEqualTo(visible.getId());
        assertThat(receipt.category()).isEqualTo("FOLLOW");
        assertThat(receipt.unreadCount()).isEqualTo(7L);
    }

    @Test void blockCommittedDuringAggregateReadWithholdsTheWholeReceipt() {
        var note = note(owner, actor, NotificationCategory.FOLLOW);
        when(repository.findOwned(note.getId(), owner)).thenReturn(Optional.of(note));
        when(graph.blockedEitherWay(owner, actor)).thenReturn(false, true);
        when(counter.fresh(owner)).thenReturn(1L);
        assertThat(reader.receipt(owner, note.getId())).isEmpty();
        verify(graph, times(2)).blockedEitherWay(owner, actor);
    }

    @Test void safeSystemReceiptSurvivesAnUnknownBadgeButDoesNotInventZero() {
        var system = note(owner, null, NotificationCategory.SECURITY_ALERT);
        when(repository.findOwned(system.getId(), owner)).thenReturn(Optional.of(system));
        when(counter.fresh(owner)).thenThrow(new IllegalStateException("synthetic count outage"));
        var receipt = reader.receipt(owner, system.getId()).orElseThrow();
        assertThat(receipt.category()).isEqualTo("SECURITY_ALERT");
        assertThat(receipt.unreadCount()).isNull();
        verifyNoInteractions(graph);
    }

    private static NotificationEntity note(UUID recipient, UUID actor, NotificationCategory category) {
        return new NotificationEntity(UUID.randomUUID(), recipient, category, actor, "USER", actor, null, Instant.now());
    }
}
