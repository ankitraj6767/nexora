package com.nexora.realtime;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.messaging.domain.MessageService;
import com.nexora.messaging.domain.PresenceService;
import com.nexora.messaging.infrastructure.BlockRealtimeFanout;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.SocialGraph;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.data.redis.connection.DefaultMessage;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;

/**
 * A block drops presence subscriptions that predate it, on both sides, silently — and leaves everyone else's alone.
 */
@DisplayName("realtime: a block drops the pair's live presence subscriptions")
class RealtimeBlockDropTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final PresenceService online = Mockito.mock(PresenceService.class);
    private final ConnectionRegistry registry = new ConnectionRegistry(new SimpleMeterRegistry());
    private final RealtimeSubscriber subscriber = new RealtimeSubscriber(registry, new Frames(json),
            Mockito.mock(MessageService.class), Mockito.mock(com.nexora.notifications.api.NotificationRealtimeRead.class),
            json, new RealtimeRestrictionFilter(online, Mockito.mock(com.nexora.messaging.domain.ReceiptService.class)),
            new SimpleMeterRegistry());

    private final UUID blocker = Uuid7.generate();
    private final UUID blocked = Uuid7.generate();
    private final UUID bystander = Uuid7.generate();

    @BeforeEach
    void currentlyPermittedPresence() {
        when(online.canSeeOnline(any(),any())).thenReturn(true);
    }

    private final class Socket {
        final List<String> frames = new ArrayList<>();
        final RealtimeConnection connection;

        Socket(UUID userId, String channel) throws Exception {
            WebSocketSession session = Mockito.mock(WebSocketSession.class);
            when(session.getId()).thenReturn(Uuid7.generate().toString());
            when(session.isOpen()).thenReturn(true);
            doAnswer(call -> frames.add(((TextMessage) call.getArgument(0)).getPayload()))
                    .when(session).sendMessage(any());
            connection = new RealtimeConnection(session, "127.0.0.1", NOW, new FrameBudget(Clock.systemUTC(), 50));
            connection.authenticate(principal(userId), "token");
            registry.register(connection);
            registry.attachUser(userId, connection);
            connection.addSubscription(channel);
            registry.subscribe(channel, connection);
        }
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }

    private void publish(RealtimeNotice notice) throws Exception {
        byte[] body = json.writeValueAsString(notice).getBytes(StandardCharsets.UTF_8);
        subscriber.onMessage(new DefaultMessage(notice.channel().getBytes(StandardCharsets.UTF_8), body), null);
    }

    private RealtimeNotice drop(UUID channelOwner) {
        return RealtimeNotice.of(BlockRealtimeFanout.NOTICE_TYPE, RealtimeChannel.presence(channelOwner), blocker,
                Map.of("a", blocker.toString(), "b", blocked.toString()));
    }

    private static RealtimeNotice presence(UUID subject) {
        return RealtimeNotice.of("PRESENCE", RealtimeChannel.presence(subject), subject, Map.of("online", true));
    }

    @Test
    @DisplayName("the blocked account stops receiving the blocker's presence, and is told nothing")
    void blockedLosesBlockersPresence() throws Exception {
        String channel = RealtimeChannel.presence(blocker).name();
        Socket blockedSocket = new Socket(blocked, channel);
        Socket bystanderSocket = new Socket(bystander, channel);
        Socket blockersOwnSocket = new Socket(blocker, channel);

        publish(drop(blocker));

        assertThat(blockedSocket.frames).as("the drop is silent").isEmpty();
        assertThat(blockedSocket.connection.isSubscribed(channel)).isFalse();
        assertThat(registry.subscribers(channel)).doesNotContain(blockedSocket.connection)
                .contains(bystanderSocket.connection, blockersOwnSocket.connection);
        assertThat(bystanderSocket.frames).as("the control notice is never forwarded").isEmpty();

        publish(presence(blocker));
        assertThat(blockedSocket.frames).isEmpty();
        assertThat(bystanderSocket.frames).singleElement().asString().contains("PRESENCE");
    }

    @Test
    @DisplayName("the blocker stops receiving the blocked account's presence too")
    void blockerLosesBlockedPresence() throws Exception {
        String channel = RealtimeChannel.presence(blocked).name();
        Socket blockerSocket = new Socket(blocker, channel);

        publish(drop(blocked));

        assertThat(blockerSocket.connection.isSubscribed(channel)).isFalse();
        assertThat(blockerSocket.frames).isEmpty();
    }

    @Test
    @DisplayName("a notice on a channel neither party owns, or with a malformed pair, drops nothing")
    void ignoresUnrelatedOrMalformed() throws Exception {
        String channel = RealtimeChannel.presence(bystander).name();
        Socket blockedSocket = new Socket(blocked, channel);

        publish(RealtimeNotice.of(BlockRealtimeFanout.NOTICE_TYPE, RealtimeChannel.presence(bystander), blocker,
                Map.of("a", blocker.toString(), "b", blocked.toString())));
        publish(RealtimeNotice.of(BlockRealtimeFanout.NOTICE_TYPE, RealtimeChannel.presence(bystander), blocker,
                Map.of("a", "not-a-uuid", "b", bystander.toString())));

        assertThat(blockedSocket.connection.isSubscribed(channel)).isTrue();
        assertThat(blockedSocket.frames).isEmpty();
    }
}
