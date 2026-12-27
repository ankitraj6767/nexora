package com.nexora.realtime;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.messaging.domain.ConversationMembership;
import com.nexora.messaging.domain.PresenceService;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.security.NexoraPrincipal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;

/**
 * Community channel subscription: membership is the grant, and every other caller is refused
 * the same way a missing community is.
 */
@DisplayName("channel subscription guard: community channels")
class ChannelSubscriptionGuardTest {

    private final ConversationMembership conversations = Mockito.mock(ConversationMembership.class);
    private final PresenceService presence = Mockito.mock(PresenceService.class);
    private final CommunityAccess communities = Mockito.mock(CommunityAccess.class);
    private ChannelSubscriptionGuard guard;

    private final UUID member = Uuid7.generate();
    private final UUID stranger = Uuid7.generate();
    private final UUID communityId = Uuid7.generate();

    @BeforeEach
    void create() {
        guard = new ChannelSubscriptionGuard(conversations, presence, communities);
    }

    @Test
    void aMemberMaySubscribe() {
        when(communities.canSubscribeRealtime(communityId, member)).thenReturn(true);
        assertThat(guard.permits(principal(member), communityChannel())).isTrue();
    }

    @Test
    void aNonMemberIsRefused() {
        when(communities.canSubscribeRealtime(communityId, stranger)).thenReturn(false);
        assertThat(guard.permits(principal(stranger), communityChannel())).isFalse();
    }

    @Test
    void anAnonymousSessionIsRefusedWithoutAskingTheModule() {
        assertThat(guard.permits(NexoraPrincipal.anonymous(), communityChannel())).isFalse();
        Mockito.verifyNoInteractions(communities);
    }

    @Test
    void aLookupFailureFailsClosed() {
        when(communities.canSubscribeRealtime(communityId, member))
                .thenThrow(new RuntimeException("database unavailable"));
        assertThat(guard.permits(principal(member), communityChannel())).isFalse();
    }

    @Test
    void aNullPrincipalIsRefused() {
        assertThat(guard.permits(null, communityChannel())).isFalse();
    }

    @Test
    void currentPresenceDecisionPermitsOnlyAuthorizedOtherAccount() {
        var viewer=principal(member);
        var channel=RealtimeChannel.presence(stranger);
        when(presence.canSeeOnline(viewer,stranger)).thenReturn(true,false);
        assertThat(guard.permits(viewer,channel)).isTrue();
        assertThat(guard.permits(viewer,channel)).isFalse();
        Mockito.verify(presence,Mockito.times(2)).canSeeOnline(viewer,stranger);
    }

    @Test
    void presenceDependencyFailureFailsClosedAndOwnEchoStillAllowed() {
        var viewer=principal(member);
        when(presence.canSeeOnline(viewer,stranger)).thenThrow(new IllegalStateException("unavailable"));
        assertThat(guard.permits(viewer,RealtimeChannel.presence(stranger))).isFalse();
        assertThat(guard.permits(viewer,RealtimeChannel.presence(member))).isTrue();
        Mockito.verify(presence,Mockito.never()).canSeeOnline(viewer,member);
    }

    private RealtimeChannel communityChannel() {
        return new RealtimeChannel(RealtimeChannel.Kind.COMMUNITY, communityId);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
