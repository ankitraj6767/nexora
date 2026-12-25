package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.notifications.infrastructure.PairBudgetStore;
import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.cache.InMemoryCache;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * {@code unread:notifications:<recipientId>}: read through for 30 s, evicted on create, read, read-all and the block
 * purge — quietly on the first three, loudly on the purge.
 */
@DisplayName("notifications: unread count cache")
class NotificationUnreadCountCacheTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private final UUID recipient = Uuid7.generate();
    private final UUID other = Uuid7.generate();
    private final NotificationRepository notifications = Mockito.mock(NotificationRepository.class);
    private final NotificationPreferenceCheck preferences = Mockito.mock(NotificationPreferenceCheck.class);
    private final SocialGraph graph = Mockito.mock(SocialGraph.class);
    private final RealtimeBus bus = Mockito.mock(RealtimeBus.class);

    @BeforeEach void noBlocksByDefault() {
        when(graph.blockSnapshot(recipient)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(), true));
    }
    private final InMemoryCache store = new InMemoryCache(new ObjectMapper(), CLOCK);

    private NotificationService service(CachePort cache) {
        return new NotificationService(notifications, Mockito.mock(NotificationGroupStore.class),
                Mockito.mock(PairBudgetStore.class), preferences, graph,
                bus, PropertiesFixture.defaults(), CLOCK,
                Mockito.mock(NotificationDeliveryService.class), Mockito.mock(MutedKeywords.class),
                Mockito.mock(InteractionLimits.class), List.of(),
                Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class), cache);
    }

    private CacheKey key(UUID id) {
        return CacheKey.of("notifications", id.toString());
    }

    @Test
    @DisplayName("the badge is counted once, then served from the cache")
    void hitAfterMiss() {
        when(notifications.countUnread(recipient)).thenReturn(4L);
        NotificationService service = service(store);

        assertThat(service.unreadCount(viewer(recipient))).isEqualTo(4L);
        assertThat(service.unreadCount(viewer(recipient))).isEqualTo(4L);

        verify(notifications, times(1)).countUnread(recipient);
    }

    @Test
    void blockAndUnblockChangeAStillWarmBadgeWithoutAwaitingPurge() {
        when(notifications.countUnread(recipient)).thenReturn(4L);
        when(notifications.countUnreadExcluding(recipient, Set.of(other))).thenReturn(2L);
        NotificationService service = service(store);
        // A pre-upgrade raw numeric cache cannot override the live snapshot.
        store.put(CacheNamespace.UNREAD_COUNT, key(recipient), 99L);
        assertThat(service.unreadCount(viewer(recipient))).isEqualTo(4L);
        when(graph.blockSnapshot(recipient)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(other), true));
        assertThat(service.unreadCount(viewer(recipient))).isEqualTo(2L);
        assertThat(service.unreadCount(viewer(recipient))).isEqualTo(2L);
        when(graph.blockSnapshot(recipient)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(), true));
        assertThat(service.unreadCount(viewer(recipient))).isEqualTo(4L);
        verify(notifications, times(2)).countUnread(recipient);
        verify(notifications, times(1)).countUnreadExcluding(recipient, Set.of(other));
    }

    @Test
    void incompleteGraphSnapshotIsUnknownEvenWithWarmCacheAndCannotMarkAll() {
        store.put(CacheNamespace.UNREAD_COUNT, key(recipient), 12L);
        when(graph.blockSnapshot(recipient)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(), false));
        NotificationService service = service(store);
        assertThatThrownBy(() -> service.unreadCount(viewer(recipient)))
                .isInstanceOfSatisfying(com.nexora.platform.error.NexoraException.class,
                        ex -> assertThat(ex.code()).isEqualTo(com.nexora.platform.error.ErrorCode.DEPENDENCY_UNAVAILABLE));
        assertThatThrownBy(() -> service.markAllRead(viewer(recipient)))
                .isInstanceOf(com.nexora.platform.error.NexoraException.class);
        Mockito.verifyNoInteractions(notifications);
    }

    @Test
    void markAllUsesSameFilteredSnapshotAndReportsOnlyVisibleRows() {
        when(graph.blockSnapshot(recipient)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(other), true));
        when(notifications.markAllReadExcluding(recipient, NOW, Set.of(other))).thenReturn(2);
        assertThat(service(store).markAllRead(viewer(recipient))).isEqualTo(2);
        verify(notifications).markAllReadExcluding(recipient, NOW, Set.of(other));
        verify(notifications, Mockito.never()).markAllRead(any(), any());
    }

    @Test
    @DisplayName("creating a notification evicts the recipient's badge")
    void createEvicts() {
        store.put(CacheNamespace.UNREAD_COUNT, key(recipient), 0L);
        when(preferences.allowsInApp(any(UUID.class), any(NotificationCategory.class))).thenReturn(true);
        when(notifications.save(any(NotificationEntity.class))).thenAnswer(inv -> inv.getArgument(0));

        Optional<NotificationEntity> created = service(store).notify(
                NotificationService.Notify.of(recipient, NotificationCategory.FOLLOW, null, null, null));

        assertThat(created).isPresent();
        assertThat(store.get(CacheNamespace.UNREAD_COUNT, key(recipient), Long.class)).isEmpty();
    }

    @Test
    void publisherCarriesOnlyInternalSubjectHintNotAnOldGatewayVisiblePayload() {
        when(preferences.allowsInApp(any(UUID.class), any(NotificationCategory.class))).thenReturn(true);
        when(notifications.save(any(NotificationEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        var created = service(store).notify(NotificationService.Notify.of(recipient,
                NotificationCategory.SECURITY_ALERT, null, null, null)).orElseThrow();
        var capture = org.mockito.ArgumentCaptor.forClass(com.nexora.platform.realtime.RealtimeNotice.class);
        verify(bus).publish(capture.capture());
        var hint = capture.getValue();
        assertThat(hint.type()).isEqualTo("NOTIFICATION");
        assertThat(hint.subjectId()).isEqualTo(created.getId());
        assertThat(hint.data()).isEmpty();
        verify(notifications, Mockito.never()).countUnread(any());
    }

    @Test
    @DisplayName("a Redis failure on the create path does not cost the recipient the notification")
    void createSurvivesACacheOutage() {
        CachePort broken = Mockito.mock(CachePort.class);
        doThrow(new CachePort.CacheEvictionFailedException("down", null)).when(broken).evictAll(any(), any());
        when(preferences.allowsInApp(any(UUID.class), any(NotificationCategory.class))).thenReturn(true);
        when(notifications.save(any(NotificationEntity.class))).thenAnswer(inv -> inv.getArgument(0));

        assertThat(service(broken).notify(
                NotificationService.Notify.of(recipient, NotificationCategory.FOLLOW, null, null, null)))
                .isPresent();
    }

    @Test
    @DisplayName("marking one read evicts the badge")
    void markReadEvicts() {
        store.put(CacheNamespace.UNREAD_COUNT, key(recipient), 3L);
        UUID id = Uuid7.generate();
        when(notifications.findOwned(id, recipient)).thenReturn(Optional.of(new NotificationEntity(id, recipient,
                NotificationCategory.FOLLOW, other, "USER", other, null, NOW)));

        service(store).markRead(viewer(recipient), id);

        assertThat(store.get(CacheNamespace.UNREAD_COUNT, key(recipient), Long.class)).isEmpty();
    }

    @Test
    @DisplayName("read-all evicts the badge")
    void markAllReadEvicts() {
        store.put(CacheNamespace.UNREAD_COUNT, key(recipient), 3L);

        service(store).markAllRead(viewer(recipient));

        assertThat(store.get(CacheNamespace.UNREAD_COUNT, key(recipient), Long.class)).isEmpty();
    }

    @Test
    @DisplayName("the block purge evicts both parties' badges")
    void purgeEvictsBoth() {
        store.put(CacheNamespace.UNREAD_COUNT, key(recipient), 3L);
        store.put(CacheNamespace.UNREAD_COUNT, key(other), 1L);

        new NotificationPurgeHandler(notifications, Mockito.mock(NotificationGroupStore.class), CLOCK, store)
                .handle(Mockito.mock(OutboxEvent.class), payload(recipient, other));

        assertThat(store.get(CacheNamespace.UNREAD_COUNT, key(recipient), Long.class)).isEmpty();
        assertThat(store.get(CacheNamespace.UNREAD_COUNT, key(other), Long.class)).isEmpty();
    }

    @Test
    @DisplayName("a block purge whose eviction fails throws, so the outbox retries it")
    void purgeEvictionIsLoud() {
        CachePort broken = Mockito.mock(CachePort.class);
        doThrow(new CachePort.CacheEvictionFailedException("down", null))
                .when(broken).evictAll(eq(CacheNamespace.UNREAD_COUNT), any());

        NotificationPurgeHandler handler =
                new NotificationPurgeHandler(notifications, Mockito.mock(NotificationGroupStore.class), CLOCK, broken);
        assertThatThrownBy(() -> handler.handle(Mockito.mock(OutboxEvent.class), payload(recipient, other)))
                .isInstanceOf(CachePort.CacheEvictionFailedException.class);
    }

    private static com.fasterxml.jackson.databind.JsonNode payload(UUID blocker, UUID blocked) {
        return new ObjectMapper().createObjectNode()
                .put("blockerId", blocker.toString())
                .put("blockedId", blocked.toString());
    }

    private static NexoraPrincipal viewer(UUID userId) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
