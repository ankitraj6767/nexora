package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.notifications.infrastructure.PairBudgetStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Limit;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class NotificationCursorPagingTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00.123456Z");
    private final UUID recipient = UUID.randomUUID(), blocked = UUID.randomUUID(), allowed = UUID.randomUUID();
    private final NotificationRepository rows = mock(NotificationRepository.class);
    private final SocialGraph graph = mock(SocialGraph.class);
    private final NotificationService service = new NotificationService(rows, mock(NotificationGroupStore.class),
            mock(PairBudgetStore.class), mock(NotificationPreferenceCheck.class), graph, mock(RealtimeBus.class),
            PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC), mock(NotificationDeliveryService.class),
            mock(MutedKeywords.class), mock(InteractionLimits.class), List.of());
    private final NexoraPrincipal viewer = principal(recipient);

    @Test void exactCompositeKeyAndStableContinuation() {
        var a = row(3, null); var b = row(2, null); var c = row(1, null);
        when(rows.findForRecipientFirstPage(recipient, Limit.of(9))).thenReturn(List.of(a, b, c));
        var first = service.listPage(viewer, Set.of(), null, 2);
        assertThat(first.items()).containsExactly(a, b);
        assertThat(first.nextCursor()).isNotBlank();
        when(rows.findForRecipientAfterKey(recipient, NOW, b.getId(), Limit.of(9))).thenReturn(List.of(c));
        var second = service.listPage(viewer, Set.of(), first.nextCursor(), 2);
        assertThat(second.items()).containsExactly(c);
        assertThat(second.nextCursor()).isNull();
        assertThat(second.totalCount()).isNull();
        verify(rows).findForRecipientAfterKey(recipient, NOW, b.getId(), Limit.of(9));
    }

    @Test void completeBlockSnapshotPreservesVisibleContinuationAndCannotBeReplayedAcrossAccountOrFilter() {
        var a = row(2, allowed); var b = row(1, null);
        when(graph.blockSnapshot(recipient)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(blocked), true));
        when(rows.findForRecipientFirstPageExcluding(recipient, Set.of(blocked), Limit.of(5)))
                .thenReturn(List.of(a,b));
        when(graph.blockedAmong(recipient, Set.of(allowed))).thenReturn(Set.of());
        var first = service.listPage(viewer, Set.of(), null, 1);
        assertThat(first.items()).containsExactly(a);
        assertThat(first.nextCursor()).isNotBlank();
        var foreign = principal(UUID.randomUUID());
        assertThatThrownBy(() -> service.listPage(foreign, Set.of(), first.nextCursor(), 1))
                .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
        assertThatThrownBy(() -> service.listPage(viewer, Set.of(NotificationCategory.FOLLOW), first.nextCursor(), 1))
                .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
        when(rows.findForRecipientAfterKeyExcluding(recipient, Set.of(blocked), NOW, a.getId(), Limit.of(5)))
                .thenReturn(List.of(b));
        var second = service.listPage(viewer, Set.of(), first.nextCursor(), 1);
        assertThat(second.items()).containsExactly(b);
        assertThat(second.nextCursor()).isNull();
    }

    @Test void incompleteBlockSnapshotCannotAnchorEntirelyWithheldWindow() {
        var a = row(5, blocked); var b = row(4, blocked); var c = row(3, blocked);
        var d = row(2, blocked); var e = row(1, allowed);
        when(graph.blockSnapshot(recipient)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(), false));
        when(rows.findForRecipientFirstPage(recipient, Limit.of(5))).thenReturn(List.of(a, b, c, d, e));
        when(graph.blockedAmong(recipient, Set.of(blocked))).thenReturn(Set.of(blocked));
        assertThatThrownBy(() -> service.listPage(viewer, Set.of(), null, 1))
                .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
    }

    @Test void equalCategorySetInDifferentOrderUsesSameCursor() {
        var selected = List.of(NotificationCategory.FRIEND_REQUEST, NotificationCategory.FOLLOW);
        var a = row(2, null); var b = row(1, null);
        when(rows.findByCategoriesFirstPage(eq(recipient), anyCollection(), eq(Limit.of(5))))
                .thenReturn(List.of(a, b));
        var first = service.listPage(viewer, selected, null, 1);
        assertThat(first.items()).containsExactly(a);
        when(rows.findByCategoriesAfterKey(eq(recipient), anyCollection(), eq(NOW), eq(a.getId()), eq(Limit.of(5))))
                .thenReturn(List.of(b));
        var next = service.listPage(viewer, selected.reversed(), first.nextCursor(), 1);
        assertThat(next.items()).containsExactly(b);
        assertThat(next.nextCursor()).isNull();
    }

    private NotificationEntity row(long id, UUID actor) {
        return new NotificationEntity(new UUID(0, id), recipient, NotificationCategory.FOLLOW, actor, "USER", actor, null, NOW);
    }
    private static NexoraPrincipal principal(UUID owner) {
        return new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", "IN");
    }
}
