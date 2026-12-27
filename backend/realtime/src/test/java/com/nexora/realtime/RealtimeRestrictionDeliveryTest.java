package com.nexora.realtime;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.messaging.domain.MessageService;
import com.nexora.messaging.domain.PresenceService;
import com.nexora.messaging.domain.ReceiptService;
import com.nexora.messaging.domain.ConversationMembership;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.PresenceStore;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.socialgraph.api.Relationship;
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
import java.util.Collection;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The gateway withholds read receipts and presence from an account the signal's owner restricts — at delivery, so
 * a subscription made before the restriction is covered — matching what the HTTP read paths already return.
 */
@DisplayName("realtime: restricted accounts receive no receipts or presence")
class RealtimeRestrictionDeliveryTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final ReceiptService receiptGate=Mockito.mock(ReceiptService.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final PresenceStore activity = Mockito.mock(PresenceStore.class);
    private final PresenceService online = new PresenceService(activity, Mockito.mock(ParticipantRepository.class),
            Mockito.mock(ConversationMembership.class), privacy);
    private final Map<UUID,PrivacyLevel> onlineSettings = new HashMap<>();

    private final ConnectionRegistry registry = new ConnectionRegistry(new SimpleMeterRegistry());
    private final RealtimeSubscriber subscriber = new RealtimeSubscriber(registry, new Frames(json),
            Mockito.mock(MessageService.class), Mockito.mock(com.nexora.notifications.api.NotificationRealtimeRead.class),
            json, new RealtimeRestrictionFilter(online, receiptGate),
            new SimpleMeterRegistry());

    private final UUID owner = Uuid7.generate();       // reads, or whose presence it is; restricts `restricted`
    private final UUID restricted = Uuid7.generate();
    private final UUID bystander = Uuid7.generate();

    @BeforeEach
    void currentPrivacy() {
        when(receiptGate.canSeeRealtimeReceipt(any(),any(),any(),any())).thenAnswer(call -> {
            NexoraPrincipal viewer=call.getArgument(0);UUID reader=call.getArgument(3);
            return !socialGraph.restricts(reader,viewer.userId());
        });
        when(privacy.settingsOf(Mockito.<Collection<UUID>>any())).thenAnswer(call -> {
            Collection<UUID> ids=call.getArgument(0);
            Map<UUID,PrivacySettings> result=new HashMap<>();
            for(UUID id:ids) {
                Map<PrivacySetting,Object> values=new EnumMap<>(PrivacySetting.class);
                values.putAll(PrivacySettings.defaults(id,false).values());
                values.put(PrivacySetting.SHOW_ONLINE_STATUS,onlineSettings.getOrDefault(id,PrivacyLevel.FRIENDS));
                result.put(id,new PrivacySettings(id,values,Set.of(PrivacySetting.SHOW_ONLINE_STATUS.key()),false));
            }
            return result;
        });
        when(privacy.relationshipFor(any(),any())).thenAnswer(call -> {
            NexoraPrincipal viewer=call.getArgument(0); UUID subject=call.getArgument(1);
            return new Relationship(viewer.userId(),subject,false,socialGraph.blockedEitherWay(viewer.userId(),subject),
                    true,true,true,false,false,socialGraph.restricts(subject,viewer.userId()),-1);
        });
    }

    /** A connected, authenticated socket subscribed to {@code channel}, recording the frames it is sent. */
    private final class Socket {
        final List<String> frames = new ArrayList<>();

        Socket(UUID userId, String channel) throws Exception {
            WebSocketSession session = Mockito.mock(WebSocketSession.class);
            when(session.getId()).thenReturn(Uuid7.generate().toString());
            when(session.isOpen()).thenReturn(true);
            doAnswer(call -> frames.add(((TextMessage) call.getArgument(0)).getPayload()))
                    .when(session).sendMessage(any());
            RealtimeConnection connection = new RealtimeConnection(session, "127.0.0.1", NOW,
                    new FrameBudget(Clock.systemUTC(), 50));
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

    private static RealtimeNotice receipt(RealtimeChannel conversation, UUID reader) {
        return RealtimeNotice.of("RECEIPT", conversation, reader,
                Map.of("messageId", Uuid7.generate().toString(), "userId", reader.toString(), "state", "READ"));
    }

    private static RealtimeNotice presence(UUID subject, boolean online) {
        return RealtimeNotice.of("PRESENCE", RealtimeChannel.presence(subject), subject, Map.of("online", online));
    }

    @Test
    @DisplayName("a group read receipt reaches the other members and not the member the reader restricts")
    void groupReceiptWithheldFromRestrictedMember() throws Exception {
        RealtimeChannel group = RealtimeChannel.conversation(Uuid7.generate());
        Socket restrictedSocket = new Socket(restricted, group.name());
        Socket bystanderSocket = new Socket(bystander, group.name());
        when(socialGraph.restricts(owner, restricted)).thenReturn(true);

        publish(receipt(group, owner));

        assertThat(restrictedSocket.frames).isEmpty();
        assertThat(bystanderSocket.frames).singleElement().asString().contains("RECEIPT", owner.toString());
    }

    @Test
    @DisplayName("a presence subscription made before the restriction stops receiving, and resumes on unrestrict")
    void presenceSubscriptionPredatingRestriction() throws Exception {
        String channel = RealtimeChannel.presence(owner).name();
        // Subscribed while not restricted — the guard permitted it then.
        Socket restrictedSocket = new Socket(restricted, channel);
        Socket bystanderSocket = new Socket(bystander, channel);

        when(socialGraph.restricts(owner, restricted)).thenReturn(true);
        publish(presence(owner, true));

        assertThat(restrictedSocket.frames).as("no transition reaches the restricted viewer").isEmpty();
        assertThat(bystanderSocket.frames).singleElement().asString().contains("PRESENCE");

        // Suppressed, not unsubscribed: nothing the restricted client could notice, and unrestrict just works.
        when(socialGraph.restricts(owner, restricted)).thenReturn(false);
        publish(presence(owner, false));
        assertThat(restrictedSocket.frames).singleElement().asString().contains("PRESENCE");
    }

    @Test
    @DisplayName("the check is by the channel's subject, once per viewer per notice, and fails closed")
    void checkedOncePerViewerAndFailsClosed() throws Exception {
        String channel = RealtimeChannel.presence(owner).name();
        Socket phone = new Socket(restricted, channel);
        Socket laptop = new Socket(restricted, channel);
        when(socialGraph.restricts(owner, restricted)).thenThrow(new IllegalStateException("graph down"));

        publish(presence(owner, true));

        assertThat(phone.frames).isEmpty();
        assertThat(laptop.frames).isEmpty();
        verify(socialGraph, times(1)).restricts(owner, restricted);
    }

    @Test
    void existingSubscriptionsRecheckBothAccountsCurrentOnlineSettingsWithoutActivityLookup() throws Exception {
        String channel=RealtimeChannel.presence(owner).name();
        Socket viewer=new Socket(restricted,channel);
        Socket secondDevice=new Socket(restricted,channel);
        Socket otherViewer=new Socket(bystander,channel);
        Socket own=new Socket(owner,channel);

        publish(presence(owner,true));
        assertThat(viewer.frames).hasSize(1); assertThat(secondDevice.frames).hasSize(1);
        assertThat(otherViewer.frames).hasSize(1); assertThat(own.frames).hasSize(1);

        onlineSettings.put(restricted,PrivacyLevel.NO_ONE);
        publish(presence(owner,false));
        assertThat(viewer.frames).hasSize(1); assertThat(secondDevice.frames).hasSize(1);
        assertThat(otherViewer.frames).hasSize(2); assertThat(own.frames).hasSize(2);

        onlineSettings.put(owner,PrivacyLevel.NO_ONE);
        onlineSettings.put(restricted,PrivacyLevel.FRIENDS);
        publish(presence(owner,true));
        assertThat(viewer.frames).hasSize(1); assertThat(otherViewer.frames).hasSize(2);
        assertThat(own.frames).hasSize(3);

        onlineSettings.put(owner,PrivacyLevel.FRIENDS);
        when(socialGraph.blockedEitherWay(restricted,owner)).thenReturn(true);
        publish(presence(owner,false));
        assertThat(viewer.frames).hasSize(1); assertThat(otherViewer.frames).hasSize(3);
        when(socialGraph.blockedEitherWay(restricted,owner)).thenReturn(false);
        publish(presence(owner,true));
        assertThat(viewer.frames).hasSize(2); assertThat(secondDevice.frames).hasSize(2);
        assertThat(otherViewer.frames).hasSize(4); assertThat(own.frames).hasSize(5);
        Mockito.verifyNoInteractions(activity);
    }

    @Test
    void exactReceiptGateOncePerViewerAndNoOwnEchoOrStalePayload() throws Exception {
        RealtimeChannel group=RealtimeChannel.conversation(Uuid7.generate());
        Socket phone=new Socket(restricted,group.name());
        Socket laptop=new Socket(restricted,group.name());
        Socket another=new Socket(bystander,group.name());
        Socket own=new Socket(owner,group.name());
        UUID message=Uuid7.generate();
        doAnswer(call->!((NexoraPrincipal)call.getArgument(0)).userId().equals(restricted))
                .when(receiptGate).canSeeRealtimeReceipt(any(),Mockito.eq(group.id()),Mockito.eq(message),Mockito.eq(owner));
        var exact=RealtimeNotice.of("RECEIPT",group,owner,Map.of("messageId",message.toString(),"userId",owner.toString(),"state","READ"));
        publish(exact);
        assertThat(phone.frames).isEmpty(); assertThat(laptop.frames).isEmpty();
        assertThat(another.frames).singleElement().asString().contains(message.toString(),owner.toString(),"READ");
        assertThat(own.frames).isEmpty();
        verify(receiptGate,times(1)).canSeeRealtimeReceipt(Mockito.argThat(p->p.userId().equals(restricted)),Mockito.eq(group.id()),Mockito.eq(message),Mockito.eq(owner));
        verify(receiptGate,times(1)).canSeeRealtimeReceipt(Mockito.argThat(p->p.userId().equals(bystander)),Mockito.eq(group.id()),Mockito.eq(message),Mockito.eq(owner));
        verify(receiptGate,Mockito.never()).canSeeRealtimeReceipt(Mockito.argThat(p->p.userId().equals(owner)),any(),any(),any());

        Mockito.clearInvocations(receiptGate);
        publish(RealtimeNotice.of("RECEIPT",group,owner,Map.of("messageId",message.toString(),"userId",bystander.toString(),"state","READ")));
        publish(RealtimeNotice.of("RECEIPT",group,owner,Map.of("messageId","1-1-1-1-1","userId",owner.toString(),"state","READ")));
        publish(RealtimeNotice.of("RECEIPT",group,owner,Map.of("messageId",message.toString(),"userId",owner.toString(),"state","DELIVERED")));
        publish(RealtimeNotice.of("RECEIPT",group,owner,Map.of("messageId",message.toString(),"userId",owner.toString(),"state","READ","extra","unexpected")));
        assertThat(another.frames).hasSize(1);
        Mockito.verifyNoInteractions(receiptGate);
    }

    @Test
    void currentReceiptDependencyFailureSilentlyWithholds() throws Exception {
        RealtimeChannel group=RealtimeChannel.conversation(Uuid7.generate());
        Socket viewer=new Socket(restricted,group.name());
        Mockito.doThrow(new IllegalStateException("unavailable"))
                .when(receiptGate).canSeeRealtimeReceipt(any(),any(),any(),any());
        publish(receipt(group,owner));
        assertThat(viewer.frames).isEmpty();
    }

    @Test
    @DisplayName("only receipts and presence are filtered; typing matches the HTTP path, which does not filter restrict")
    void otherFramesUnaffected() throws Exception {
        RealtimeChannel group = RealtimeChannel.conversation(Uuid7.generate());
        Socket restrictedSocket = new Socket(restricted, group.name());
        when(socialGraph.restricts(owner, restricted)).thenReturn(true);

        publish(RealtimeNotice.of("TYPING", group, owner, Map.of("userId", owner.toString())));

        assertThat(restrictedSocket.frames).singleElement().asString().contains("TYPING");
        verify(socialGraph, Mockito.never()).restricts(any(), any());
    }
}
