package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.feed.api.FeedKind;
import com.nexora.feed.api.RankedHomePage;
import com.nexora.feed.api.RankedHomePage.Continuation;
import com.nexora.feed.infrastructure.*;
import com.nexora.feed.web.RankedHomePageController;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.MutedKeywordFilter;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.api.PostView;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.data.redis.connection.RedisStandaloneConfiguration;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * Ordinary all-public HOME browsing through the native controller with real disposable PostgreSQL
 * membership and the actual acknowledged loopback Redis store. No external services or live data.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class RankedHomeContinuationDbTest {
    private static final Instant NOW = Instant.parse("2026-12-31T00:00:00Z");

    @Test void defaultDisabledAndEmptySnapshotHaveExactReceipts() throws Exception {
        try (var f = new Fixture()) {
            assertThat(f.service(false, f.store).available()).isFalse();
            assertError(() -> f.read(f.service(false, f.store), null, 2), ErrorCode.DEPENDENCY_UNAVAILABLE);
            assertThat(f.service.available()).isTrue();
            var empty = f.read(null, 2);
            assertThat(empty.kind()).isEqualTo(RankedHomePage.Kind.HOME);
            assertThat(empty.items()).isEmpty();
            assertThat(empty.nextCursor()).isNull();
            assertThat(empty.continuation()).isEqualTo(Continuation.EXHAUSTED);
            var json = f.mapper.readTree(f.mapper.writeValueAsString(empty));
            assertThat(json.has("nextCursor")).isTrue();
            assertThat(json.get("nextCursor").isNull()).isTrue();
        }
    }

    @Test void originalOlderFirstDoesNotDuplicateAndMatchesLegacyFirstPage() {
        try (var f = new Fixture()) {
            f.seed(3, false);
            f.scores.put(f.ids.get(0), 20);
            f.scores.put(f.ids.get(1), 10);
            f.scores.put(f.ids.get(2), 30);
            var legacy = f.legacy(2);
            var first = f.read(null, 2);
            assertThat(ids(first)).containsExactlyElementsOf(legacy);
            assertThat(f.drain(first, 2)).containsExactlyInAnyOrderElementsOf(f.ids).doesNotHaveDuplicates();
        }
    }

    @Test void originalNewestThenOldestDoesNotLoseMiddle() {
        try (var f = new Fixture()) {
            f.seed(3, false);
            f.scores.put(f.ids.get(0), 30);
            f.scores.put(f.ids.get(1), 10);
            f.scores.put(f.ids.get(2), 20);
            var first = f.read(null, 2);
            assertThat(ids(first)).containsExactlyElementsOf(f.legacy(2));
            assertThat(f.drain(first, 2)).containsExactlyInAnyOrderElementsOf(f.ids).doesNotHaveDuplicates();
        }
    }

    @Test void overlappingStreamsAndEqualTimesDrainAllRetainedMembership() {
        try (var f = new Fixture()) {
            f.seed(101, true);
            var first = f.read(null, 5);
            assertThat(ids(first)).containsExactlyElementsOf(f.legacy(5));
            assertThat(f.drain(first, 5)).containsExactlyInAnyOrderElementsOf(f.ids).doesNotHaveDuplicates();
        }
    }

    @Test void retainedLimitIsExplicitAfterEveryRetainedRankedMemberIsDrained() {
        try (var f = new Fixture()) {
            f.seed(801, false);
            var page = f.read(null, 100);
            var all = new ArrayList<>(ids(page));
            int version = page.rankingVersion();
            for (int i = 0; i < 800 && page.nextCursor() != null; i++) {
                page = f.read(page.nextCursor(), 100);
                assertThat(page.rankingVersion()).isEqualTo(version);
                all.addAll(ids(page));
            }
            assertThat(page.continuation()).isEqualTo(Continuation.RETAINED_LIMIT);
            assertThat(page.nextCursor()).isNull();
            assertThat(all).containsExactlyInAnyOrderElementsOf(f.ids.subList(0, 800)).doesNotHaveDuplicates();
        }
    }

    @Test void replayReprojectsCurrentVoluntaryFiltersAndKeepsExactSuccessor() {
        try (var f = new Fixture()) {
            f.seed(20, false);
            var first = f.read(null, 2);
            String cursor = first.nextCursor();
            var original = f.read(cursor, 2);
            var replay = f.read(cursor, 2);
            assertThat(ids(replay)).isEqualTo(ids(original));
            assertThat(replay.nextCursor()).isEqualTo(original.nextCursor());
            // The person explicitly hid the first planned post after viewing it.
            f.hidden.add(ids(original).getFirst());
            // Simulate current ordinary timeline membership changing for the other planned post.
            f.jdbc.update("DELETE FROM feed_timeline_entry WHERE user_id=? AND post_id=?",
                    f.owner, ids(original).getLast());
            var current = f.read(cursor, 2);
            assertThat(current.items()).isEmpty();
            assertThat(current.nextCursor()).isEqualTo(original.nextCursor());
            assertThat(current.continuation()).isEqualTo(Continuation.MORE);
            assertThat(f.drain(f.read(current.nextCursor(), 2), 2)).doesNotContainAnyElementsOf(ids(original));
        }
    }

    @Test void emptyCurrentWindowStillAdvancesAndKeepsPinnedVersion() {
        try (var f = new Fixture()) {
            f.seed(20, false, false);
            f.hidden.addAll(f.ids.subList(0, 6));
            var first = f.read(null, 2);
            assertThat(first.items()).isEmpty();
            assertThat(first.continuation()).isEqualTo(Continuation.MORE);
            var page = f.read(first.nextCursor(), 2);
            assertThat(page.items()).isNotEmpty();
            assertThat(page.rankingVersion()).isEqualTo(first.rankingVersion());
            assertThat(f.drain(page, 2)).containsExactlyInAnyOrderElementsOf(f.ids.subList(6, 20));
        }
    }

    @Test void newlyArrivedOrdinaryPostAppearsOnlyAfterRefresh() {
        try (var f = new Fixture()) {
            f.seed(20, false);
            var first = f.read(null, 2);
            UUID late = UUID.randomUUID();
            f.insert(late, f.general, NOW.plusSeconds(10));
            f.scores.put(late, 10000);
            assertThat(f.drain(first, 2)).doesNotContain(late);
            assertThat(ids(f.read(null, 2))).contains(late);
        }
    }

    @Test void simultaneousSameContinuationCommitsOneImmutablePage() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.seed(20, false);
            var first = f.read(null, 2);
            var synchronizedStore = f.barrierStore();
            var service = f.service(true, synchronizedStore);
            var a = pool.submit(() -> f.read(service, first.nextCursor(), 2));
            var b = pool.submit(() -> f.read(service, first.nextCursor(), 2));
            var pa = a.get(30, TimeUnit.SECONDS);
            var pb = b.get(30, TimeUnit.SECONDS);
            assertThat(ids(pa)).isEqualTo(ids(pb));
            assertThat(pa.nextCursor()).isEqualTo(pb.nextCursor());
            assertThat(f.store.read(f.owner).state().sessions().getFirst().pages()).hasSize(2);
            assertThat(f.drain(f.read(pa.nextCursor(), 2), 2)).doesNotContainAnyElementsOf(ids(pa));
        }
    }

    @Test void repeatedFreshReadsRetireOldestFirstOnlyAndStayWithinThreeSessions() {
        try (var f = new Fixture()) {
            f.seed(20, false);
            String oldest = f.read(null, 2).nextCursor();
            String latest = oldest;
            for (int i = 0; i < 5; i++) {
                f.clock.advance(Duration.ofMillis(1));
                latest = f.read(null, 2).nextCursor();
            }
            assertThat(f.store.read(f.owner).state().sessions()).hasSize(3);
            assertError(() -> f.read(oldest, 2), ErrorCode.INVALID_CURSOR);
            assertThat(f.read(latest, 2).items()).isNotEmpty();
        }
    }

    @Test void threeRecentlyContinuedSessionsAreProtectedThenOldestInactiveRetires() {
        try (var f = new Fixture()) {
            f.seed(20, false);
            List<String> old = new ArrayList<>();
            List<Instant> expiries = new ArrayList<>();
            for (int i = 0; i < 3; i++) {
                var first = f.read(null, 2);
                old.add(first.nextCursor());
                f.read(first.nextCursor(), 2);
                expiries.add(f.clock.instant().plus(RankedHomeSessionState.LIFETIME));
                f.clock.advance(Duration.ofSeconds(1));
            }
            assertError(() -> f.read(null, 2), ErrorCode.RATE_LIMITED);
            f.clock.advance(Duration.ofSeconds(120));
            var fresh = f.read(null, 2);
            assertThat(fresh.continuation()).isEqualTo(Continuation.MORE);
            assertError(() -> f.read(old.getFirst(), 2), ErrorCode.INVALID_CURSOR);
            assertThat(f.store.read(f.owner).state().sessions()).hasSize(3);
            assertThat(f.store.read(f.owner).state().sessions().stream().map(RankedHomeSessionState.Session::expiresAt))
                    .contains(expiries.get(1), expiries.get(2));
        }
    }

    @Test void simultaneousRefreshAndContinuationCannotRetireSuccessfulProtectedPage() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.seed(20, false);
            var oldest = f.read(null, 2);
            f.clock.advance(Duration.ofMillis(1)); f.read(null, 2);
            f.clock.advance(Duration.ofMillis(1)); f.read(null, 2);
            var synchronizedStore = f.barrierStore();
            var service = f.service(true, synchronizedStore);
            var refresh = pool.submit(() -> f.read(service, null, 2));
            var continuing = pool.submit(() -> {
                try { return f.read(service, oldest.nextCursor(), 2); }
                catch (NexoraException e) {
                    assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR);
                    return null;
                }
            });
            assertThat(refresh.get(30, TimeUnit.SECONDS).continuation()).isEqualTo(Continuation.MORE);
            var continued = continuing.get(30, TimeUnit.SECONDS);
            assertThat(f.store.read(f.owner).state().sessions()).hasSize(3);
            if (continued != null) {
                assertThat(f.read(continued.nextCursor(), 2).items()).isNotEmpty();
            } else {
                assertError(() -> f.read(oldest.nextCursor(), 2), ErrorCode.INVALID_CURSOR);
            }
        }
    }

    @Test void absoluteExpiryNeverRenewsOnSuccessfulContinuation() {
        try (var f = new Fixture()) {
            f.seed(20, false);
            var first = f.read(null, 2);
            assertThat(f.redis.getExpire("nexora:v1:ranked-home:" + f.owner, TimeUnit.MILLISECONDS))
                    .isPositive().isLessThanOrEqualTo(600000);
            f.clock.advance(Duration.ofMinutes(9));
            var second = f.read(first.nextCursor(), 2);
            assertThat(f.redis.getExpire("nexora:v1:ranked-home:" + f.owner, TimeUnit.MILLISECONDS))
                    .isPositive().isLessThanOrEqualTo(60000);
            assertThat(f.store.read(f.owner).state().sessions().getFirst().expiresAt())
                    .isEqualTo(NOW.plus(Duration.ofMinutes(10)));
            f.clock.advance(Duration.ofMinutes(1));
            assertError(() -> f.read(second.nextCursor(), 2), ErrorCode.INVALID_CURSOR);
        }
    }

    @Test void incompatibleRankVersionRequiresExplicitRestartAndLaterRankFailureIsRetryable() {
        try (var f = new Fixture()) {
            f.seed(20, false, false);
            var first = f.read(null, 2);
            when(f.ranker.weightsVersion(RankingVariant.CONTROL)).thenReturn(2);
            assertError(() -> f.read(first.nextCursor(), 2), ErrorCode.INVALID_CURSOR);
            when(f.ranker.weightsVersion(RankingVariant.CONTROL)).thenReturn(1);
            var page = f.read(first.nextCursor(), 2);
            // Drain the remainder of first merged window (six candidates).
            page = f.read(page.nextCursor(), 2);
            String next = page.nextCursor();
            f.rankFailure.set(true);
            assertError(() -> f.read(next, 2), ErrorCode.DEPENDENCY_UNAVAILABLE);
            f.rankFailure.set(false);
            var resumed = f.read(next, 2);
            assertThat(resumed.rankingVersion()).isEqualTo(1);
            assertThat(ids(resumed)).isNotEmpty();
        }
    }

    @Test void initialChronologicalFallbackRemainsPinnedAcrossLaterWindows() {
        try (var f = new Fixture()) {
            f.seed(20, false);
            f.rankFailure.set(true);
            var first = f.read(null, 2);
            assertThat(first.rankingVersion()).isZero();
            f.rankFailure.set(false);
            assertThat(f.drain(first, 2)).containsExactlyInAnyOrderElementsOf(f.ids);
        }
    }

    @Test void unacknowledgedStoreOperationNeverReturnsAContinuation() {
        try (var f = new Fixture()) {
            f.seed(20, false);
            var broken = mock(RankedHomeContinuationStore.class);
            when(broken.read(f.owner)).thenReturn(f.store.read(f.owner));
            when(broken.replace(eq(f.owner), any(), any(), any()))
                    .thenThrow(new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE));
            assertError(() -> f.read(f.service(true, broken), null, 2), ErrorCode.DEPENDENCY_UNAVAILABLE);
            assertThat(f.store.read(f.owner).state().sessions()).isEmpty();
        }
    }

    @Test void actualUnavailableLoopbackRedisIsNotATerminalEmptyFeed() throws Exception {
        try (var f = new Fixture();
             var socket = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            f.seed(20, false);
            // A dedicated loopback listener deliberately does not speak Redis. No external service is used.
            var config = org.springframework.data.redis.connection.lettuce.LettuceClientConfiguration.builder()
                    .commandTimeout(Duration.ofMillis(500)).shutdownTimeout(Duration.ZERO).build();
            var connection = new LettuceConnectionFactory(
                    new RedisStandaloneConfiguration("127.0.0.1", socket.getLocalPort()), config);
            connection.afterPropertiesSet();
            try {
                var unavailable = new StringRedisTemplate(connection);
                unavailable.afterPropertiesSet();
                var failedStore = new RankedHomeContinuationStore(unavailable, f.mapper);
                assertError(() -> f.read(f.service(true, failedStore), null, 2), ErrorCode.DEPENDENCY_UNAVAILABLE);
            } finally {
                connection.destroy();
            }
        }
    }

    private static void assertError(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, ErrorCode expected) {
        assertThatThrownBy(call).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(expected));
    }

    private static List<UUID> ids(RankedHomePage page) {
        return page.items().stream().map(PostView::id).toList();
    }

    private static final class MutableClock extends Clock {
        private final AtomicReference<Instant> now = new AtomicReference<>(NOW);
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return now.get(); }
        void advance(Duration elapsed) { now.updateAndGet(value -> value.plus(elapsed)); }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID(), general = UUID.randomUUID(), pull = UUID.randomUUID();
        final NexoraPrincipal viewer = new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(Role.USER), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        final MutableClock clock = new MutableClock();
        final JdbcTemplate jdbc;
        final org.hibernate.SessionFactory emf;
        final TransactionTemplate tx;
        final TimelineEntryRepository timeline;
        final PullAuthorRepository pulls;
        final LettuceConnectionFactory redisFactory;
        final StringRedisTemplate redis;
        final ObjectMapper mapper = new PlatformConfiguration().nexoraObjectMapper();
        final RankedHomeContinuationStore store;
        final FeedService feed;
        final RankedHomeContinuationService service;
        final FeedRanker ranker = mock(FeedRanker.class);
        final AtomicReference<Boolean> rankFailure = new AtomicReference<>(false);
        final RateLimiter rate = mock(RateLimiter.class);
        final Map<UUID, Integer> scores = new ConcurrentHashMap<>();
        final Map<UUID, PostView> views = new ConcurrentHashMap<>();
        final Set<UUID> hidden = ConcurrentHashMap.newKeySet();
        final List<UUID> ids = new ArrayList<>();

        @SuppressWarnings("unchecked")
        Fixture() {
            String configuredPort = System.getenv("NEXORA_TEST_RANKED_HOME_REDIS_PORT");
            if (configuredPort == null || !configuredPort.matches("[0-9]{1,5}")) {
                throw new IllegalStateException("Dedicated disposable loopback Redis port is required.");
            }
            int port = Integer.parseInt(configuredPort);
            if (port < 1 || port > 65535) throw new IllegalStateException("Invalid disposable Redis port.");
            redisFactory = new LettuceConnectionFactory(new RedisStandaloneConfiguration("127.0.0.1", port));
            redisFactory.afterPropertiesSet();
            redis = new StringRedisTemplate(redisFactory);
            redis.afterPropertiesSet();
            store = new RankedHomeContinuationStore(redis, mapper);

            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(TimelineEntryEntity.class)
                    .addAnnotatedClass(PullAuthorEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            timeline = factory.getRepository(TimelineEntryRepository.class);
            pulls = factory.getRepository(PullAuthorRepository.class);
            var negative = mock(NegativeSignalRepository.class);
            when(negative.hiddenPostIds(owner)).thenAnswer(i -> List.copyOf(hidden));
            var hydration = mock(PostFeedHydration.class);
            when(hydration.hydrate(eq(viewer), any())).thenAnswer(i -> {
                List<UUID> ordered = i.getArgument(1);
                return ordered.stream().map(views::get).toList();
            });
            var conversations = mock(FeedConversationModel.class);
            when(conversations.current()).thenReturn(FeedConversationModel.Snapshot.EMPTY);
            var variants = mock(RankingVariantSelector.class);
            when(variants.variantFor(viewer)).thenReturn(RankingVariant.CONTROL);
            when(ranker.weightsVersion(RankingVariant.CONTROL)).thenReturn(1);
            when(ranker.weightsVersion()).thenReturn(1);
            when(ranker.score(any(), any(), eq(RankingVariant.CONTROL))).thenAnswer(i -> {
                if (rankFailure.get()) throw new IllegalStateException("Synthetic ranking dependency unavailable");
                FeedRanker.Candidate c = i.getArgument(0);
                return (double) scores.getOrDefault(c.postId(), 0);
            });
            ObjectProvider<MutedKeywordFilter> filters = mock(ObjectProvider.class);
            when(filters.getIfAvailable()).thenReturn(mock(MutedKeywordFilter.class));
            feed = new FeedService(timeline, pulls, negative, mock(SeenMarkerRepository.class),
                    mock(PostAccess.class), hydration, mock(SocialGraph.class), mock(PrivacyDecisionService.class),
                    mock(ContentSafety.class), ranker, rate, PropertiesFixture.defaults(), clock,
                    mock(com.nexora.posts.api.PostCandidates.class), mock(com.nexora.posts.api.HashtagFollows.class),
                    mock(com.nexora.profiles.api.InterestProfile.class), mock(com.nexora.moderation.api.ReachLimits.class),
                    mock(com.nexora.communities.api.CommunityAccess.class), mock(ObjectProvider.class), variants,
                    mock(FeedExperimentRecorder.class), conversations, filters);
            service = service(true, store);
        }

        RankedHomeContinuationService service(boolean enabled, RankedHomeContinuationStore selectedStore) {
            return new RankedHomeContinuationService(feed, timeline, pulls, selectedStore, rate,
                    PropertiesFixture.defaults(), clock, enabled);
        }

        void seed(int count, boolean ties) { seed(count, ties, true); }

        void seed(int count, boolean ties, boolean includePull) {
            if (includePull) {
                jdbc.update("INSERT INTO feed_pull_author(user_id,author_id) VALUES (?,?)", owner, pull);
            }
            for (int i = 0; i < count; i++) {
                UUID id = new UUID(0, count - i);
                ids.add(id);
                insert(id, i % 3 == 0 ? pull : general, ties ? NOW : NOW.minusSeconds(i + 1));
                scores.put(id, 0);
            }
        }

        void insert(UUID id, UUID author, Instant time) {
            jdbc.update("""
                    INSERT INTO feed_timeline_entry(user_id,post_id,author_id,post_created_at,source)
                    VALUES (?, ?, ?, ?, 'FOLLOW')
                    """, owner, id, author, Timestamp.from(time));
            var view = mock(PostView.class);
            when(view.id()).thenReturn(id);
            when(view.createdAt()).thenReturn(time);
            when(view.audience()).thenReturn("PUBLIC");
            views.put(id, view);
        }

        RankedHomePage read(String cursor, int limit) { return read(service, cursor, limit); }

        RankedHomePage read(RankedHomeContinuationService selected, String cursor, int limit) {
            return tx.execute(s -> {
                CurrentPrincipal.set(viewer);
                try {
                    return new RankedHomePageController(selected).rankedHomePage(limit, cursor);
                } finally {
                    CurrentPrincipal.clear();
                }
            });
        }

        List<UUID> legacy(int limit) {
            return tx.execute(s -> feed.read(viewer, FeedKind.HOME, null, limit).items().stream().map(PostView::id).toList());
        }

        List<UUID> drain(RankedHomePage first, int limit) {
            var output = new ArrayList<>(ids(first));
            var page = first;
            for (int i = 0; i < 800 && page.nextCursor() != null; i++) {
                assertThat(page.nextCursor()).matches("[A-Za-z0-9_-]{43}");
                page = read(page.nextCursor(), limit);
                assertThat(page.rankingVersion()).isEqualTo(first.rankingVersion());
                output.addAll(ids(page));
            }
            assertThat(page.nextCursor()).isNull();
            assertThat(page.continuation()).isNotEqualTo(Continuation.MORE);
            assertThat(new HashSet<>(output)).hasSize(output.size());
            return output;
        }

        RankedHomeContinuationStore barrierStore() {
            var observed = spy(store);
            var barrier = new CyclicBarrier(2);
            var count = new AtomicInteger();
            doAnswer(i -> {
                if (count.getAndIncrement() < 2) barrier.await(20, TimeUnit.SECONDS);
                return i.callRealMethod();
            }).when(observed).replace(eq(owner), any(), any(), any());
            return observed;
        }

        @Override public void close() {
            jdbc.update("DELETE FROM feed_timeline_entry WHERE user_id=?", owner);
            jdbc.update("DELETE FROM feed_pull_author WHERE user_id=?", owner);
            emf.close();
            redis.delete("nexora:v1:ranked-home:" + owner);
            redisFactory.destroy();
        }
    }
}
