package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.socialgraph.api.GraphEvents;
import com.nexora.socialgraph.api.InviteEvents;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.InviteStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("invite links")
class InviteLinkServiceTest {

    private static final Instant NOW = Instant.parse("2026-05-01T12:00:00Z");
    private static final UUID INVITER = UUID.fromString("00000000-0000-7000-8000-000000000001");
    private static final UUID INVITEE = UUID.fromString("00000000-0000-7000-8000-000000000002");
    private static final UUID INVITE = UUID.fromString("00000000-0000-7000-8000-0000000000aa");

    private final InviteStore store = mock(InviteStore.class);
    private final FollowRepository follows = mock(FollowRepository.class);
    private final SocialGraph graph = mock(SocialGraph.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
    private final PrivacySettings inviterSettings = mock(PrivacySettings.class);
    private final DomainEventPublisher events = mock(DomainEventPublisher.class);
    private InviteLinkService invites;

    @BeforeEach
    void setUp() {
        invites = new InviteLinkService(store, follows, graph, accounts, privacy, mock(RateLimiter.class),
                mock(SignedCursor.class), events, Clock.fixed(NOW, ZoneOffset.UTC),
                mock(com.nexora.socialgraph.infrastructure.GraphCounterStore.class));
        when(privacy.settingsOf(INVITER)).thenReturn(inviterSettings);
        AccountDirectory.Account inviter = mock(AccountDirectory.Account.class);
        when(inviter.state()).thenReturn(NexoraPrincipal.AccountState.ACTIVE);
        when(accounts.findById(INVITER)).thenReturn(Optional.of(inviter));
    }

    @Nested
    @DisplayName("minting")
    class Minting {

        @Test
        @DisplayName("returns a 128-bit base64url token and stores only its SHA-256")
        void storesOnlyTheHash() {
            NexoraPrincipal actor = principal(INVITER);

            InviteLinkService.CreatedInvite created = invites.create(actor, 5, null);

            assertThat(created.token()).hasSize(22);
            assertThat(InviteLinkService.isWellFormed(created.token())).isTrue();
            ArgumentCaptor<byte[]> hash = ArgumentCaptor.forClass(byte[].class);
            verify(store).insert(any(), eq(INVITER), hash.capture(), eq(5), isNull(), any());
            assertThat(hash.getValue()).isEqualTo(Hashing.sha256(created.token()));
            assertThat(created.invite().status()).isEqualTo("ACTIVE");
            assertThat(created.toString()).doesNotContain(created.token());
        }

        @Test
        @DisplayName("refuses out-of-range limits and lifetimes")
        void validates() {
            NexoraPrincipal actor = principal(INVITER);

            assertThatThrownBy(() -> invites.create(actor, 0, null)).isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> invites.create(actor, null, NOW.plusSeconds(60)))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> invites.create(actor, null, NOW.plus(java.time.Duration.ofDays(400))))
                    .isInstanceOf(NexoraException.class);
        }

        @Test
        @DisplayName("revoking somebody else's link is a 404")
        void revokeIsOwnerOnly() {
            when(store.findOwned(INVITE, INVITEE)).thenReturn(Optional.empty());

            assertThatThrownBy(() -> invites.revoke(principal(INVITEE), INVITE))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));
            verify(store, never()).revoke(any(), any(), any());
        }
    }

    @Nested
    @DisplayName("lookup")
    class Lookup {

        @Test
        @DisplayName("a malformed token never reaches the database; a dead one reads as absent")
        void deadTokensAreAbsent() {
            assertThat(invites.inviterFor("not-a-token")).isEmpty();
            assertThat(invites.inviterFor(null)).isEmpty();
            verify(store, never()).findLive(any(), any());

            String token = Hashing.randomToken(16);
            when(store.findLive(any(), any())).thenReturn(Optional.empty());
            assertThat(invites.inviterFor(token)).isEmpty();
        }

        @Test
        @DisplayName("registration with a dead token records nothing")
        void deadTokenAtRegistration() {
            when(store.findLive(any(), any())).thenReturn(Optional.empty());

            invites.recordRegistration(Hashing.randomToken(16), INVITEE);

            verify(store, never()).insertPendingRedemption(any(), any(), any(), any());
        }

        @Test
        @DisplayName("registration with a live token records a pending redemption, and nothing else yet")
        void liveTokenAtRegistration() {
            String token = Hashing.randomToken(16);
            when(store.findLive(any(), any())).thenReturn(Optional.of(
                    new InviteStore.Row(INVITE, INVITER, null, 0, null, null, NOW)));

            invites.recordRegistration(token, INVITEE);

            verify(store).insertPendingRedemption(INVITEE, INVITE, INVITER, NOW);
            verify(follows, never()).save(any());
            verify(events, never()).publish(any());
        }
    }

    @Nested
    @DisplayName("completion at email verification")
    class Completion {

        @BeforeEach
        void pending() {
            when(store.findPendingRedemption(INVITEE))
                    .thenReturn(Optional.of(new InviteStore.Redemption(INVITEE, INVITE, INVITER)));
            when(store.claimUse(INVITE, NOW)).thenReturn(true);
            when(follows.findByFollowerIdAndFolloweeId(INVITEE, INVITER)).thenReturn(Optional.empty());
        }

        @Test
        @DisplayName("an open inviter is followed, and both events are published")
        void followsAnOpenInviter() {
            when(inviterSettings.flag(PrivacySetting.FOLLOW_APPROVAL_REQUIRED)).thenReturn(false);

            invites.completeRegistration(INVITEE);

            ArgumentCaptor<FollowEntity> edge = ArgumentCaptor.forClass(FollowEntity.class);
            verify(follows).save(edge.capture());
            assertThat(edge.getValue().getState()).isEqualTo("ACTIVE");
            verify(store).completeRedemption(INVITEE, "ACTIVE", NOW);
            ArgumentCaptor<com.nexora.platform.event.DomainEvent> published =
                    ArgumentCaptor.forClass(com.nexora.platform.event.DomainEvent.class);
            verify(events, org.mockito.Mockito.times(2)).publish(published.capture());
            assertThat(published.getAllValues()).hasExactlyElementsOfTypes(
                    GraphEvents.FollowCreated.class, InviteEvents.InviteAccepted.class);
            InviteEvents.InviteAccepted accepted = (InviteEvents.InviteAccepted) published.getAllValues().get(1);
            assertThat(accepted.inviterId()).isEqualTo(INVITER);
            assertThat(accepted.inviteeId()).isEqualTo(INVITEE);
            assertThat(accepted.followState()).isEqualTo("ACTIVE");
        }

        @Test
        @DisplayName("an inviter who approves followers gets a request, not a follower")
        void requestsAPrivateInviter() {
            when(inviterSettings.flag(PrivacySetting.FOLLOW_APPROVAL_REQUIRED)).thenReturn(true);

            invites.completeRegistration(INVITEE);

            ArgumentCaptor<FollowEntity> edge = ArgumentCaptor.forClass(FollowEntity.class);
            verify(follows).save(edge.capture());
            assertThat(edge.getValue().getState()).isEqualTo("PENDING");
            verify(store).completeRedemption(INVITEE, "PENDING", NOW);
        }

        @Test
        @DisplayName("a block either way skips the follow")
        void blockSkips() {
            when(graph.blockedEitherWay(INVITEE, INVITER)).thenReturn(true);

            invites.completeRegistration(INVITEE);

            verify(follows, never()).save(any());
            verify(store).completeRedemption(INVITEE, "SKIPPED", NOW);
        }

        @Test
        @DisplayName("a link revoked or used up since registration drops the redemption entirely")
        void deadLinkDropsTheRedemption() {
            when(store.claimUse(INVITE, NOW)).thenReturn(false);

            invites.completeRegistration(INVITEE);

            verify(store).deleteRedemption(INVITEE);
            verify(follows, never()).save(any());
            verify(events, never()).publish(any());
        }

        @Test
        @DisplayName("nothing pending is a no-op")
        void nothingPending() {
            when(store.findPendingRedemption(INVITEE)).thenReturn(Optional.empty());

            invites.completeRegistration(INVITEE);

            verify(store, never()).claimUse(any(), any());
        }
    }

    @Test
    @DisplayName("the inviter is suggested only while there is no edge and they have not opted out")
    void suggestion() {
        when(store.completedInviterSince(eq(INVITEE), any())).thenReturn(Optional.of(INVITER));
        when(follows.findByFollowerIdAndFolloweeId(INVITEE, INVITER)).thenReturn(Optional.empty());
        when(inviterSettings.flag(PrivacySetting.PROFILE_SUGGEST_TO_OTHERS)).thenReturn(true);
        assertThat(invites.inviterToSuggest(INVITEE)).contains(INVITER);

        when(inviterSettings.flag(PrivacySetting.PROFILE_SUGGEST_TO_OTHERS)).thenReturn(false);
        assertThat(invites.inviterToSuggest(INVITEE)).isEmpty();
    }

    private static NexoraPrincipal principal(UUID userId) {
        NexoraPrincipal principal = mock(NexoraPrincipal.class);
        when(principal.userId()).thenReturn(userId);
        return principal;
    }
}
