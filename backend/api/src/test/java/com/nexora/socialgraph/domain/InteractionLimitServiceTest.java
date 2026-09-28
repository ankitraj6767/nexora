package com.nexora.socialgraph.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.InteractionLimits.Surface;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
import com.nexora.socialgraph.infrastructure.InteractionLimitStore;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("socialgraph: interaction limits")
class InteractionLimitServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final UUID owner = Uuid7.generate();
    private final UUID actor = Uuid7.generate();

    private final InteractionLimitStore store = Mockito.mock(InteractionLimitStore.class);
    private final FollowRepository follows = Mockito.mock(FollowRepository.class);
    private final FriendshipRepository friendships = Mockito.mock(FriendshipRepository.class);
    private final InteractionLimitService limits =
            new InteractionLimitService(store, follows, friendships, Clock.fixed(NOW, ZoneOffset.UTC));

    InteractionLimitServiceTest() {
        when(follows.findByFollowerIdAndFolloweeId(any(), any())).thenReturn(Optional.empty());
    }

    private void limitOn(boolean comments, boolean messages, boolean mentions, boolean nonFollowers,
                         boolean recentFollowers) {
        when(store.findActive(owner, NOW)).thenReturn(Optional.of(new InteractionLimitStore.Row(owner,
                NOW.minus(Duration.ofDays(1)), NOW.plus(Duration.ofDays(6)), comments, messages, mentions,
                nonFollowers, recentFollowers)));
    }

    private void actorFollowsOwnerSince(Instant since) {
        when(follows.findByFollowerIdAndFolloweeId(actor, owner)).thenReturn(Optional.of(
                new FollowEntity(Uuid7.generate(), actor, owner, FollowEntity.State.ACTIVE, since)));
    }

    @Nested
    @DisplayName("who is limited")
    class Audience {

        @Test
        @DisplayName("a non-follower is limited on a covered surface and not on an uncovered one")
        void nonFollower() {
            limitOn(true, false, true, true, true);
            assertThat(limits.limits(owner, actor, Surface.COMMENTS)).isTrue();
            assertThat(limits.limits(owner, actor, Surface.MENTIONS)).isTrue();
            assertThat(limits.limits(owner, actor, Surface.MESSAGES)).isFalse();
        }

        @Test
        @DisplayName("a follower of under seven days is a recent follower; an older one is not limited")
        void recentFollower() {
            limitOn(true, true, true, false, true);
            actorFollowsOwnerSince(NOW.minus(Duration.ofDays(2)));
            assertThat(limits.limits(owner, actor, Surface.COMMENTS)).isTrue();

            actorFollowsOwnerSince(NOW.minus(Duration.ofDays(8)));
            assertThat(limits.limits(owner, actor, Surface.COMMENTS)).isFalse();
        }

        @Test
        @DisplayName("limiting only non-followers leaves recent followers alone")
        void nonFollowersOnly() {
            limitOn(true, true, true, true, false);
            actorFollowsOwnerSince(NOW.minus(Duration.ofDays(1)));
            assertThat(limits.limits(owner, actor, Surface.COMMENTS)).isFalse();
        }

        @Test
        @DisplayName("a pending follow request is not a follow")
        void pendingIsNotFollowing() {
            limitOn(true, true, true, true, false);
            when(follows.findByFollowerIdAndFolloweeId(actor, owner)).thenReturn(Optional.of(
                    new FollowEntity(Uuid7.generate(), actor, owner, FollowEntity.State.PENDING,
                            NOW.minus(Duration.ofDays(30)))));
            assertThat(limits.limits(owner, actor, Surface.COMMENTS)).isTrue();
        }

        @Test
        @DisplayName("friends and accounts the owner follows are never limited")
        void exemptions() {
            limitOn(true, true, true, true, true);
            when(friendships.existsCanonical(any(), any())).thenReturn(true);
            assertThat(limits.limits(owner, actor, Surface.COMMENTS)).isFalse();

            when(friendships.existsCanonical(any(), any())).thenReturn(false);
            when(follows.findByFollowerIdAndFolloweeId(owner, actor)).thenReturn(Optional.of(
                    new FollowEntity(Uuid7.generate(), owner, actor, FollowEntity.State.ACTIVE, NOW)));
            assertThat(limits.limits(owner, actor, Surface.COMMENTS)).isFalse();
        }

        @Test
        @DisplayName("no active limit — including an expired one, which the store does not return — limits nothing")
        void noLimit() {
            when(store.findActive(owner, NOW)).thenReturn(Optional.empty());
            assertThat(limits.limits(owner, actor, Surface.COMMENTS)).isFalse();
            assertThat(limits.limits(owner, owner, Surface.COMMENTS)).isFalse();
        }

        @Test
        @DisplayName("the batch form returns only the owners whose limit covers the actor")
        void batch() {
            UUID other = Uuid7.generate();
            when(store.findActiveAmong(any(), any())).thenReturn(List.of(
                    new InteractionLimitStore.Row(owner, NOW, NOW.plusSeconds(60), true, true, true, true, true),
                    new InteractionLimitStore.Row(other, NOW, NOW.plusSeconds(60), true, true, false, true, true)));
            assertThat(limits.ownersLimiting(actor, List.of(owner, other, actor), Surface.MENTIONS))
                    .containsExactly(owner);
        }
    }

    @Nested
    @DisplayName("owner's PUT")
    class Owner {

        private final NexoraPrincipal principal = new NexoraPrincipal(owner, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");

        @Test
        @DisplayName("defaults to seven days, every surface and both audiences, from now")
        void defaults() {
            InteractionLimitService.Limit limit = limits.set(principal, null, null, null, null);
            ArgumentCaptor<InteractionLimitStore.Row> row = ArgumentCaptor.forClass(InteractionLimitStore.Row.class);
            verify(store).upsert(row.capture());
            assertThat(row.getValue().expiresAt()).isEqualTo(NOW.plus(Duration.ofDays(7)));
            assertThat(limit.surfaces()).containsExactlyInAnyOrder(Surface.values());
            assertThat(limit.nonFollowers()).isTrue();
            assertThat(limit.recentFollowers()).isTrue();
        }

        @Test
        @DisplayName("accepts 1 to 28 days and refuses anything else, and refuses limiting nobody")
        void validation() {
            assertThat(limits.set(principal, 1, Set.of(Surface.MESSAGES), true, false).expiresAt())
                    .isEqualTo(NOW.plus(Duration.ofDays(1)));
            assertThat(limits.set(principal, 28, null, null, null).expiresAt())
                    .isEqualTo(NOW.plus(Duration.ofDays(28)));
            assertThatThrownBy(() -> limits.set(principal, 0, null, null, null)).isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> limits.set(principal, 29, null, null, null)).isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> limits.set(principal, 7, null, false, false))
                    .isInstanceOf(NexoraException.class);
        }
    }
}
