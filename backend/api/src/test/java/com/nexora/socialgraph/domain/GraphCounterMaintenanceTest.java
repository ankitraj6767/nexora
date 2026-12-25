package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.socialgraph.api.GraphEvents;
import com.nexora.socialgraph.infrastructure.BlockRepository;
import com.nexora.socialgraph.infrastructure.CloseFriendRepository;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FollowerDailyStore;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
import com.nexora.socialgraph.infrastructure.GraphCounterStore;
import com.nexora.socialgraph.infrastructure.MuteRepository;
import com.nexora.socialgraph.infrastructure.RestrictRepository;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Every edge change adjusts {@code socialgraph_counter} in its own transaction, exactly once, and only for edges that
 * count (active, not pending). The SQL itself is covered by {@code SocialGraphCountersDbTest}.
 */
@DisplayName("socialgraph: counters are maintained on every edge change")
class GraphCounterMaintenanceTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final UUID me = Uuid7.generate();
    private final UUID them = Uuid7.generate();

    private final FollowRepository follows = Mockito.mock(FollowRepository.class);
    private final FriendshipRepository friendships = Mockito.mock(FriendshipRepository.class);
    private final BlockRepository blocks = Mockito.mock(BlockRepository.class);
    private final RestrictRepository restricts = Mockito.mock(RestrictRepository.class);
    private final MuteRepository mutes = Mockito.mock(MuteRepository.class);
    private final CloseFriendRepository closeFriends = Mockito.mock(CloseFriendRepository.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
    private final GraphCounterStore counters = Mockito.mock(GraphCounterStore.class);
    private final PrivacySettings settings = Mockito.mock(PrivacySettings.class);

    @SuppressWarnings("unchecked")
    private final RelationshipWriteService writes = new RelationshipWriteService(follows, friendships, blocks,
            closeFriends, mutes, restricts, accounts, privacy, Mockito.mock(RateLimiter.class), events,
            PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC), Mockito.mock(ObjectProvider.class),
            Mockito.mock(FollowerDailyStore.class), counters);

    GraphCounterMaintenanceTest() {
        when(privacy.canViewProfile(any(), any())).thenReturn(Mockito.mock(PrivacyDecision.class));
        when(privacy.canCompleteMutualAction(any(), any())).thenReturn(Mockito.mock(PrivacyDecision.class));
        when(privacy.settingsOf(any(UUID.class))).thenReturn(settings);
        when(follows.findChurn(any(), any())).thenReturn(java.util.List.of());
        when(follows.findByFollowerIdAndFolloweeId(any(), any())).thenReturn(Optional.empty());
    }

    private NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }

    @Test
    @DisplayName("an immediate follow counts; a follow that needs approval does not, until approved")
    void followAndApproval() {
        when(settings.flag(PrivacySetting.FOLLOW_APPROVAL_REQUIRED)).thenReturn(false);
        writes.follow(principal(me), them);
        verify(counters).followActivated(me, them);

        Mockito.clearInvocations(counters);
        when(settings.flag(PrivacySetting.FOLLOW_APPROVAL_REQUIRED)).thenReturn(true);
        writes.follow(principal(Uuid7.generate()), them);
        verify(counters, never()).followActivated(any(), any());
    }

    @Test
    @DisplayName("approval counts exactly once: a second approval that matches no pending row counts nothing")
    void approvalIsConditional() {
        UUID followId = Uuid7.generate();
        FollowEntity pending = new FollowEntity(followId, them, me, FollowEntity.State.PENDING, NOW);
        when(follows.findPendingFor(followId, me)).thenReturn(Optional.of(pending));

        when(follows.activatePending(followId, me)).thenReturn(1);
        writes.approveFollowRequest(principal(me), followId);
        verify(counters).followActivated(them, me);
        ArgumentCaptor<DomainEvent> published = ArgumentCaptor.forClass(DomainEvent.class);
        verify(events).publish(published.capture());
        assertThat(published.getValue()).isInstanceOf(GraphEvents.FollowRequestApproved.class);

        Mockito.clearInvocations(counters, events);
        when(follows.activatePending(followId, me)).thenReturn(0);
        writes.approveFollowRequest(principal(me), followId);
        verify(counters, never()).followActivated(any(), any());
        verify(events, never()).publish(any());
    }

    @Test
    @DisplayName("an unfollow uncounts an active edge only, read under a row lock")
    void unfollow() {
        when(follows.findEdgeForUpdate(me, them)).thenReturn(Optional.of(
                new FollowEntity(Uuid7.generate(), me, them, FollowEntity.State.ACTIVE, NOW.minusSeconds(60))));
        writes.unfollow(principal(me), them);
        verify(counters).followDeactivated(me, them);

        Mockito.clearInvocations(counters);
        when(follows.findEdgeForUpdate(me, them)).thenReturn(Optional.of(
                new FollowEntity(Uuid7.generate(), me, them, FollowEntity.State.PENDING, NOW.minusSeconds(60))));
        writes.unfollow(principal(me), them);
        verify(counters, never()).followDeactivated(any(), any());
    }

    @Test
    @DisplayName("the block cascade uncounts each active edge in its own direction and the friendship")
    void blockCascade() {
        when(accounts.findById(them)).thenReturn(Optional.of(Mockito.mock(AccountDirectory.Account.class)));
        when(follows.findEdgeForUpdate(me, them)).thenReturn(Optional.of(
                new FollowEntity(Uuid7.generate(), me, them, FollowEntity.State.ACTIVE, NOW.minusSeconds(60))));
        when(follows.findEdgeForUpdate(them, me)).thenReturn(Optional.of(
                new FollowEntity(Uuid7.generate(), them, me, FollowEntity.State.PENDING, NOW.minusSeconds(60))));
        when(follows.deleteBothDirections(me, them)).thenReturn(2);
        when(friendships.deleteCanonical(any(), any())).thenReturn(1);

        writes.block(principal(me), them);

        verify(counters).followDeactivated(me, them);
        verify(counters, never()).followDeactivated(them, me);
        verify(counters).friendshipEnded(me, them);
    }

    @Test
    @DisplayName("restrict and unrestrict publish ids-only events, only when the state changed")
    void restrictEvents() {
        when(restricts.exists(me, them)).thenReturn(false);
        writes.restrict(principal(me), them);
        verify(events).publish(any(GraphEvents.UserRestricted.class));

        when(restricts.delete(me, them)).thenReturn(0);
        writes.unrestrict(principal(me), them);
        verify(events, never()).publish(any(GraphEvents.UserUnrestricted.class));
    }

    @Test
    @DisplayName("a keyword mute is stored normalised, replaces an existing one, publishes nothing, and is capped")
    void keywordMutes() {
        when(accounts.lockStateForSecurityChange(me)).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
        when(mutes.countActiveKeywords(eq(me), any())).thenReturn(0L);
        assertThat(writes.muteKeyword(principal(me), "  Café ", MuteEntity.Scope.ALL, null))
                .isEqualTo(new RelationshipWriteService.MutedKeyword("cafe", MuteEntity.Scope.ALL, null, NOW));
        verify(mutes).deleteKeywordMute(me, "cafe");
        verify(mutes).save(any(MuteEntity.class));
        verify(events, never()).publish(any());

        when(mutes.countActiveKeywords(eq(me), any())).thenReturn(100L);
        org.assertj.core.api.Assertions.assertThatThrownBy(
                () -> writes.muteKeyword(principal(me), "another", MuteEntity.Scope.ALL, null))
                .isInstanceOf(com.nexora.platform.error.NexoraException.class);
        org.assertj.core.api.Assertions.assertThatThrownBy(
                () -> writes.muteKeyword(principal(me), "!!!", MuteEntity.Scope.ALL, null))
                .isInstanceOf(com.nexora.platform.error.NexoraException.class);
        verify(mutes, Mockito.times(1)).save(any(MuteEntity.class));
    }
}
