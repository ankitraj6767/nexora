package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.FollowerGrowth;
import com.nexora.socialgraph.infrastructure.BlockRepository;
import com.nexora.socialgraph.infrastructure.CloseFriendRepository;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FollowerDailyStore;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
import com.nexora.socialgraph.infrastructure.MuteRepository;
import com.nexora.socialgraph.infrastructure.RestrictRepository;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The follower time series: how unfollows are counted (V1048), and how the series is assembled from them.
 *
 * <p>What this cannot check: the SQL of FollowerDailyStore, which is mocked — the upsert and the per-day grouping run
 * against PostgreSQL only.
 */
@DisplayName("follower growth")
class FollowerGrowthTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final LocalDate TODAY = LocalDate.of(2026, 9, 18);
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private final FollowRepository follows = Mockito.mock(FollowRepository.class);
    private final FollowerDailyStore daily = Mockito.mock(FollowerDailyStore.class);

    @Nested
    @DisplayName("series")
    class Series {

        private final FollowerGrowthService growth = new FollowerGrowthService(follows, daily, CLOCK);
        private final UUID creator = Uuid7.generate();

        @Test
        @DisplayName("one point per day, oldest first, gained = survivors + removed, total walked back from today")
        void assemblesTheSeries() {
            LocalDate from = TODAY.minusDays(2);
            when(daily.survivingGainsByDay(creator, from, TODAY))
                    .thenReturn(Map.of(TODAY, 3L, TODAY.minusDays(2), 1L));
            when(daily.countersByDay(creator, from, TODAY)).thenReturn(Map.of(
                    TODAY.minusDays(1), new FollowerDailyStore.Counts(2, 1),
                    TODAY, new FollowerDailyStore.Counts(0, 2)));
            when(follows.countFollowers(creator)).thenReturn(10L);

            List<FollowerGrowth.Day> series = growth.dailySeries(creator, 3);

            assertThat(series).extracting(FollowerGrowth.Day::date)
                    .containsExactly(TODAY.minusDays(2), TODAY.minusDays(1), TODAY);
            assertThat(series.get(2)).isEqualTo(new FollowerGrowth.Day(TODAY, 3, 2, 1, 10L));
            assertThat(series.get(1)).isEqualTo(new FollowerGrowth.Day(TODAY.minusDays(1), 2, 1, 1, 9L));
            assertThat(series.get(0)).isEqualTo(new FollowerGrowth.Day(TODAY.minusDays(2), 1, 0, 1, 8L));
        }

        @Test
        @DisplayName("a reconstruction that would go negative is null from there back, never clamped")
        void negativeHistoryIsNull() {
            when(daily.survivingGainsByDay(any(), any(), any())).thenReturn(Map.of(TODAY, 5L));
            when(daily.countersByDay(any(), any(), any())).thenReturn(Map.of());
            when(follows.countFollowers(creator)).thenReturn(2L);

            List<FollowerGrowth.Day> series = growth.dailySeries(creator, 3);

            assertThat(series.get(2).total()).isEqualTo(2L);
            assertThat(series.get(1).total()).isNull();
            assertThat(series.get(0).total()).isNull();
        }

        @Test
        @DisplayName("the window is clamped to 1..90")
        void clamps() {
            when(daily.survivingGainsByDay(any(), any(), any())).thenReturn(Map.of());
            when(daily.countersByDay(any(), any(), any())).thenReturn(Map.of());
            assertThat(growth.dailySeries(creator, 500)).hasSize(FollowerGrowth.MAX_DAYS);
            assertThat(growth.dailySeries(creator, 0)).hasSize(1);
        }
    }

    @Nested
    @DisplayName("counting removals")
    class Removals {

        private final BlockRepository blocks = Mockito.mock(BlockRepository.class);
        private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
        private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);

        @SuppressWarnings("unchecked")
        private final RelationshipWriteService writes = new RelationshipWriteService(follows,
                Mockito.mock(FriendshipRepository.class), blocks, Mockito.mock(CloseFriendRepository.class),
                Mockito.mock(MuteRepository.class), Mockito.mock(RestrictRepository.class), accounts,
                Mockito.mock(PrivacyDecisionService.class), Mockito.mock(RateLimiter.class), events,
                PropertiesFixture.defaults(), CLOCK, Mockito.mock(ObjectProvider.class), daily,
                Mockito.mock(com.nexora.socialgraph.infrastructure.GraphCounterStore.class));

        private final UUID me = Uuid7.generate();
        private final UUID them = Uuid7.generate();
        private final Instant followedAt = NOW.minusSeconds(5 * 86_400);

        private NexoraPrincipal principal(UUID userId) {
            return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                    NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        }

        @Test
        @DisplayName("an unfollow of an active edge is a loss for the followed account, attributed to both days")
        void unfollowCounts() {
            when(follows.findEdgeForUpdate(me, them)).thenReturn(Optional.of(
                    new FollowEntity(Uuid7.generate(), me, them, FollowEntity.State.ACTIVE, followedAt)));

            writes.unfollow(principal(me), them);

            verify(daily).recordRemoval(them, followedAt, NOW);
        }

        @Test
        @DisplayName("withdrawing a pending request is not a loss: it was never a follower")
        void pendingIsNotALoss() {
            when(follows.findEdgeForUpdate(me, them)).thenReturn(Optional.of(
                    new FollowEntity(Uuid7.generate(), me, them, FollowEntity.State.PENDING, followedAt)));

            writes.unfollow(principal(me), them);

            verify(daily, never()).recordRemoval(any(), any(), any());
        }

        @Test
        @DisplayName("a block that destroys follows both ways is a loss for each side that had an active follower")
        void blockCountsBothSides() {
            when(accounts.findById(them)).thenReturn(Optional.of(Mockito.mock(AccountDirectory.Account.class)));
            Instant theyFollowedMe = NOW.minusSeconds(86_400);
            when(follows.findEdgeForUpdate(me, them)).thenReturn(Optional.of(
                    new FollowEntity(Uuid7.generate(), me, them, FollowEntity.State.ACTIVE, followedAt)));
            when(follows.findEdgeForUpdate(them, me)).thenReturn(Optional.of(
                    new FollowEntity(Uuid7.generate(), them, me, FollowEntity.State.ACTIVE, theyFollowedMe)));
            when(follows.deleteBothDirections(me, them)).thenReturn(2);

            writes.block(principal(me), them);

            verify(daily).recordRemoval(eq(them), eq(followedAt), eq(NOW));
            verify(daily).recordRemoval(eq(me), eq(theyFollowedMe), eq(NOW));
        }
    }
}
