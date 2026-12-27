package com.nexora.realtime;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.messaging.domain.MessageService;
import com.nexora.notifications.api.NotificationRealtimeRead;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.socialgraph.api.SocialGraph;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.connection.DefaultMessage;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class RealtimeNotificationDeliveryTest {
    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final NotificationRealtimeRead notifications = mock(NotificationRealtimeRead.class);
    private final ConnectionRegistry registry = new ConnectionRegistry(new SimpleMeterRegistry());
    private final RealtimeSubscriber subscriber = new RealtimeSubscriber(registry, new Frames(json),
            mock(MessageService.class), notifications, json, new RealtimeRestrictionFilter(mock(com.nexora.messaging.domain.PresenceService.class), mock(com.nexora.messaging.domain.ReceiptService.class)),
            new SimpleMeterRegistry());
    private final UUID owner = UUID.randomUUID(), id = UUID.randomUUID(), actor = UUID.randomUUID();
    private final String channel = RealtimeChannel.user(owner).name();

    @Test void legacyBrokerCountIgnoredAndOneCurrentProjectionSharedOnlyAcrossAuthorizedOwnerSockets() throws Exception {
        Socket phone = new Socket(owner, true), desktop = new Socket(owner, true);
        Socket stranger = new Socket(UUID.randomUUID(), true), revoked = new Socket(owner, false);
        when(notifications.receipt(owner, id)).thenReturn(Optional.of(new NotificationRealtimeRead.Receipt(id, "FOLLOW", 2L)));
        publish(RealtimeNotice.of("NOTIFICATION", RealtimeChannel.user(owner), actor,
                Map.of("id", id.toString(), "category", "WRONG", "unreadCount", 99)));
        for (Socket socket : List.of(phone, desktop)) {
            assertThat(socket.frames).hasSize(1);
            var data = json.readTree(socket.frames.getFirst()).get("d");
            assertThat(data.get("id").asText()).isEqualTo(id.toString());
            assertThat(data.get("category").asText()).isEqualTo("FOLLOW");
            assertThat(data.get("unreadCount").asLong()).isEqualTo(2L);
        }
        assertThat(stranger.frames).isEmpty();
        assertThat(revoked.frames).isEmpty();
        verify(notifications, times(1)).receipt(owner, id);
    }

    @Test void currentPrivacyRejectionDropsOldHintAndFailsClosed() throws Exception {
        Socket phone = new Socket(owner, true), desktop = new Socket(owner, true);
        when(notifications.receipt(owner, id)).thenReturn(Optional.empty());
        var hint = new RealtimeNotice("NOTIFICATION", channel, id, null, Map.of());
        publish(hint);
        when(notifications.receipt(owner, id)).thenThrow(new IllegalStateException("synthetic primary outage"));
        publish(hint);
        assertThat(phone.frames).isEmpty();
        assertThat(desktop.frames).isEmpty();
        verify(notifications, times(2)).receipt(owner, id);
    }

    @Test void validSystemReceiptMayOmitUnavailableCountWithoutInventingZero() throws Exception {
        Socket phone = new Socket(owner, true);
        when(notifications.receipt(owner, id)).thenReturn(Optional.of(new NotificationRealtimeRead.Receipt(id, "SECURITY_ALERT", null)));
        publish(new RealtimeNotice("NOTIFICATION", channel, id, null, Map.of()));
        var data = json.readTree(phone.frames.getFirst()).get("d");
        assertThat(data.get("category").asText()).isEqualTo("SECURITY_ALERT");
        assertThat(data.has("unreadCount")).isFalse();
    }

    private void publish(RealtimeNotice notice) throws Exception {
        subscriber.onMessage(new DefaultMessage(channel.getBytes(StandardCharsets.UTF_8),
                json.writeValueAsBytes(notice)), null);
    }

    private final class Socket {
        final List<String> frames = new ArrayList<>();
        Socket(UUID account, boolean permitted) throws Exception {
            WebSocketSession session = mock(WebSocketSession.class);
            when(session.getId()).thenReturn(UUID.randomUUID().toString());
            when(session.isOpen()).thenReturn(true);
            doAnswer(call -> frames.add(((TextMessage) call.getArgument(0)).getPayload())).when(session).sendMessage(any());
            var connection = new RealtimeConnection(session, "127.0.0.1", Instant.now(), new FrameBudget(Clock.systemUTC(), 50));
            Set<String> permissions = permitted ? Set.of(Permission.NOTIFICATIONS_READ_OWN) : Set.of();
            connection.authenticate(new NexoraPrincipal(account, UUID.randomUUID(), Set.of(), permissions,
                    NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", "IN"), "synthetic");
            registry.register(connection);
            registry.attachUser(account, connection);
            connection.addSubscription(channel);
            registry.subscribe(channel, connection);
        }
    }
}
