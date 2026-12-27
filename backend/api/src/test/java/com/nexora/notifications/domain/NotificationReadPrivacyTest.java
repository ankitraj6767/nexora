package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationGroup;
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
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Limit;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("notification reads respect the live bidirectional block")
class NotificationReadPrivacyTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    private final UUID recipient = UUID.randomUUID();
    private final UUID blocked = UUID.randomUUID();
    private final UUID allowed = UUID.randomUUID();
    private final UUID other = UUID.randomUUID();
    private final NotificationRepository rows = mock(NotificationRepository.class);
    private final NotificationGroupStore groups = mock(NotificationGroupStore.class);
    private final SocialGraph graph = mock(SocialGraph.class);
    private final NotificationService service = new NotificationService(rows, groups, mock(PairBudgetStore.class),
            mock(NotificationPreferenceCheck.class), graph, mock(RealtimeBus.class), PropertiesFixture.defaults(),
            Clock.fixed(NOW, ZoneOffset.UTC), mock(NotificationDeliveryService.class), mock(MutedKeywords.class),
            mock(InteractionLimits.class), List.of());
    private final NexoraPrincipal viewer = new NexoraPrincipal(recipient, UUID.randomUUID(), Set.of(), Set.of(),
            NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", "IN");

    @Test
    void legacyTrayWithholdsBlockedRowsBeforePurgeAndPreservesAllowedRowsAndSystemNotices() {
        var blockedRow = row(recipient, blocked, NotificationCategory.FOLLOW);
        var allowedRow = row(recipient, allowed, NotificationCategory.FOLLOW);
        var system = row(recipient, null, NotificationCategory.SECURITY_ALERT);
        var foreign = row(other, other, NotificationCategory.FOLLOW);
        when(rows.findForRecipient(recipient, null, Limit.of(8)))
                .thenReturn(List.of(blockedRow, foreign, allowedRow, system));
        when(graph.blockedAmong(recipient, Set.of(allowed, blocked))).thenReturn(Set.of(blocked));

        assertThat(service.list(viewer, Set.of(), null, 2)).containsExactly(allowedRow, system);
        verify(graph).blockedAmong(recipient, Set.of(allowed, blocked));
    }

    @Test
    void categoryFilteredTrayUsesTheSameLiveGate() {
        var blockedRow = row(recipient, blocked, NotificationCategory.FRIEND_REQUEST);
        var allowedRow = row(recipient, allowed, NotificationCategory.FRIEND_REQUEST);
        var categories = Set.of(NotificationCategory.FRIEND_REQUEST);
        when(rows.findByCategories(recipient, categories, NOW, Limit.of(8)))
                .thenReturn(List.of(blockedRow, allowedRow));
        when(graph.blockedAmong(recipient, Set.of(allowed, blocked))).thenReturn(Set.of(blocked));

        assertThat(service.list(viewer, categories, NOW, 2)).containsExactly(allowedRow);
    }

    @Test
    void aSystemOnlyPageDoesNotRequireAGraphLookup() {
        var system = row(recipient, null, NotificationCategory.SECURITY_ALERT);
        when(rows.findForRecipient(recipient, null, Limit.of(4))).thenReturn(List.of(system));

        assertThat(service.list(viewer, Set.of(), null, 1)).containsExactly(system);
        verifyNoInteractions(graph);
    }

    @Test
    void groupDetailCannotExposeBlockedActorIdsOrTheirActivityTimestamp() {
        var group = new NotificationGroup(UUID.randomUUID(), recipient, NotificationCategory.REACTION,
                "POST", UUID.randomUUID(), 15, List.of(blocked, allowed), NOW);
        when(groups.lockOwnedComplete(group.id(), recipient)).thenReturn(Optional.of(group));
        var snapshot = new SocialGraph.BlockSnapshot(Set.of(blocked), true);
        when(graph.blockSnapshot(recipient)).thenReturn(snapshot);
        when(groups.visibleAggregate(group, snapshot.accountIds())).thenReturn(Optional.empty());
        assertThat(service.group(viewer, group.id())).isEmpty();

        // An unaffected, proven group still renders its exact count, sample and time.
        var safe = new NotificationGroup(UUID.randomUUID(), recipient, NotificationCategory.REACTION,
                "POST", UUID.randomUUID(), 8, List.of(allowed), NOW);
        when(groups.lockOwnedComplete(safe.id(), recipient)).thenReturn(Optional.of(safe));
        when(groups.visibleAggregate(safe, snapshot.accountIds())).thenReturn(Optional.of(safe));
        assertThat(service.group(viewer, safe.id())).contains(safe);
    }

    @Test
    void foreignGroupDoesNotReachTheLiveGraph() {
        var foreign = new NotificationGroup(UUID.randomUUID(), other, NotificationCategory.REACTION,
                "POST", UUID.randomUUID(), 1, List.of(blocked), NOW);
        when(groups.lockOwnedComplete(foreign.id(), recipient)).thenReturn(Optional.empty());

        assertThat(service.group(viewer, foreign.id())).isEmpty();
        verifyNoInteractions(graph);
    }

    @Test
    void markingABlockedNotificationReadIsIndistinguishableFromAbsence() {
        var row = row(recipient, blocked, NotificationCategory.FOLLOW);
        UUID groupId = UUID.randomUUID();
        row.attachToGroup(groupId);
        when(rows.findOwned(row.getId(), recipient)).thenReturn(Optional.of(row));
        when(graph.blockedEitherWay(recipient, blocked)).thenReturn(true);

        assertThatThrownBy(() -> service.markRead(viewer, row.getId()))
                .isInstanceOfSatisfying(NexoraException.class,
                        failure -> assertThat(failure.code()).isEqualTo(ErrorCode.NOTIFICATION_NOT_FOUND));
        assertThat(row.isRead()).isFalse();
        verifyNoInteractions(groups);
    }

    private static NotificationEntity row(UUID recipient, UUID actor, NotificationCategory category) {
        return new NotificationEntity(UUID.randomUUID(), recipient, category, actor,
                "USER", actor, null, NOW);
    }
}
