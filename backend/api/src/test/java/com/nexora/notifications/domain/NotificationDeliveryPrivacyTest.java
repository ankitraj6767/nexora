package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.infrastructure.DeliveryRepository;
import com.nexora.notifications.infrastructure.DeviceTokenRepository;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.platform.outbound.MailSender;
import com.nexora.platform.outbound.PushGateway;
import com.nexora.platform.outbound.PushSender;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.Test;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class NotificationDeliveryPrivacyTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private final UUID owner = UUID.randomUUID(), actor = UUID.randomUUID();
    private final DeliveryRepository deliveries = mock(DeliveryRepository.class);
    private final DeviceTokenRepository tokens = mock(DeviceTokenRepository.class);
    private final NotificationRepository notifications = mock(NotificationRepository.class);
    private final NotificationPreferenceCheck preferences = mock(NotificationPreferenceCheck.class);
    private final PushGateway push = mock(PushGateway.class);
    private final MailSender mail = mock(MailSender.class);
    private final SocialGraph graph = mock(SocialGraph.class);
    private final NotificationUnreadCounter counter = mock(NotificationUnreadCounter.class);
    private final NotificationDeliveryService service = new NotificationDeliveryService(deliveries, tokens,
            notifications, preferences, push, mail, PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC), graph, counter);

    @Test void queuedActorDeliveryAfterBlockIsSuppressedBeforeHydrationOrAnyProvider() {
        when(graph.blockedEitherWay(owner, actor)).thenReturn(true);
        for (DeliveryEntity.Channel channel : DeliveryEntity.Channel.values()) {
            var delivery = pending(actor, NotificationCategory.FRIEND_REQUEST, channel);
            service.process(delivery.getId());
            assertThat(delivery.getStatus()).isEqualTo("SUPPRESSED");
            assertThat(delivery.getErrorCode()).isEqualTo("BLOCKED");
            assertThat(delivery.getAttempts()).isZero();
        }
        verify(graph, times(2)).blockedEitherWay(owner, actor);
        verifyNoInteractions(preferences, push, mail, tokens, counter);
    }

    @Test void graphUnavailableDoesNotSendAnUncheckedActorDelivery() {
        var delivery = pending(actor, NotificationCategory.FOLLOW, DeliveryEntity.Channel.PUSH);
        when(graph.blockedEitherWay(owner, actor)).thenThrow(new IllegalStateException("synthetic graph failure"));
        assertThatThrownBy(() -> service.process(delivery.getId())).isInstanceOf(IllegalStateException.class);
        assertThat(delivery.getStatus()).isEqualTo("PENDING");
        verifyNoInteractions(preferences, push, mail, tokens, counter);
    }

    @Test void unblockedActorContinuesThroughExistingEmailPolicyAndMockProvider() {
        var delivery = pending(actor, NotificationCategory.FRIEND_REQUEST, DeliveryEntity.Channel.EMAIL);
        when(graph.blockedEitherWay(owner, actor)).thenReturn(false);
        when(preferences.deliveryProfile(owner, NotificationCategory.FRIEND_REQUEST))
                .thenReturn(Optional.of(new NotificationPreferenceCheck.DeliveryProfile(false, true,
                        false, "GENERIC", "en", "fixture@example.invalid")));
        when(preferences.displayNames(List.of(actor))).thenReturn(Map.of(actor, "Synthetic Actor"));
        service.process(delivery.getId());
        assertThat(delivery.getStatus()).isEqualTo("SENT");
        verify(mail).send(any(MailSender.MailMessage.class));
        verifyNoInteractions(push, tokens);
    }

    @Test void actorlessSecurityAlertDoesNotDependOnGraphAndReachesMockPush() {
        var delivery = pending(null, NotificationCategory.SECURITY_ALERT, DeliveryEntity.Channel.PUSH);
        when(preferences.deliveryProfile(owner, NotificationCategory.SECURITY_ALERT))
                .thenReturn(Optional.of(new NotificationPreferenceCheck.DeliveryProfile(true, false,
                        false, "GENERIC", "en", null)));
        var device = new DeviceTokenEntity(UUID.randomUUID(), owner, "synthetic-fixture-token", "FCM", "ANDROID",
                null, null, NOW);
        var sender = mock(PushSender.class);
        when(tokens.findActiveForDelivery(owner)).thenReturn(List.of(device));
        when(counter.fresh(owner)).thenThrow(new IllegalStateException("synthetic badge outage"));
        when(push.sender("FCM")).thenReturn(Optional.of(sender));
        when(sender.send(eq(device.getToken()), any(PushSender.PushMessage.class)))
                .thenReturn(PushSender.Result.sent("synthetic-receipt"));
        service.process(delivery.getId());
        assertThat(delivery.getStatus()).isEqualTo("SENT");
        verify(sender).send(eq(device.getToken()), argThat(msg -> msg.badge() == null));
        verifyNoInteractions(graph, mail);
    }

    private DeliveryEntity pending(UUID actorId, NotificationCategory category, DeliveryEntity.Channel channel) {
        var note = new NotificationEntity(UUID.randomUUID(), owner, category, actorId, "USER", actorId, null, NOW);
        var delivery = DeliveryEntity.pending(UUID.randomUUID(), note.getId(), owner, channel, NOW);
        when(deliveries.findById(delivery.getId())).thenReturn(Optional.of(delivery));
        when(notifications.findOwned(note.getId(), owner)).thenReturn(Optional.of(note));
        return delivery;
    }
}
