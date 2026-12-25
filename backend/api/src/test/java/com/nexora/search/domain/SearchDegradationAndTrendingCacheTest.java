package com.nexora.search.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.cache.InMemoryCache;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.HashtagInsights;
import com.nexora.posts.api.PostAccess;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.search.api.SearchResults;
import com.nexora.search.infrastructure.QueryLogRepository;
import com.nexora.search.infrastructure.RecentQueryRepository;
import com.nexora.search.infrastructure.SearchDocumentRepository;
import com.nexora.search.infrastructure.TrendingRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.domain.Limit;
import org.springframework.transaction.PlatformTransactionManager;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Search degradation (the handle-suggest fallback and the health indicator it feeds) and the trending cache.
 */
@DisplayName("search: suggest fallback, health feed and trending cache")
class SearchDegradationAndTrendingCacheTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private final UUID viewerId = Uuid7.generate();
    private final UUID visible = Uuid7.generate();
    private final UUID hidden = Uuid7.generate();

    private final SearchDocumentRepository documents = Mockito.mock(SearchDocumentRepository.class);
    private final TrendingRepository trending = Mockito.mock(TrendingRepository.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final VisibilityEvaluator evaluator = Mockito.mock(VisibilityEvaluator.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final PlatformTransactionManager transactions = Mockito.mock(PlatformTransactionManager.class);
    private final SearchHealth health = new SearchHealth(CLOCK);

    private SearchService service(CachePort cache) {
        return new SearchService(documents, Mockito.mock(RecentQueryRepository.class),
                Mockito.mock(QueryLogRepository.class), trending, privacy, evaluator, accounts, socialGraph,
                Mockito.mock(ContentSafety.class), Mockito.mock(PostAccess.class),
                Mockito.mock(ProfileDirectory.class), Mockito.mock(RateLimiter.class), CLOCK,
                PropertiesFixture.defaults(), Mockito.mock(SignedCursor.class), health, cache, transactions);
    }

    @Nested
    @DisplayName("GET /search/users/suggest when the index query fails")
    class SuggestFallback {

        private void indexDown() {
            when(documents.suggestHandles(anyString(), any(), anyInt()))
                    .thenThrow(new DataAccessResourceFailureException("search_document unavailable"));
            when(accounts.findActiveByHandlePrefix(eq("as"), anyInt()))
                    .thenReturn(List.of(account(visible, "asha"), account(hidden, "asher"), account(viewerId, "ask")));
            PrivacySettings settings = Mockito.mock(PrivacySettings.class);
            when(settings.level(PrivacySetting.PROFILE_SEARCHABILITY)).thenReturn(PrivacyLevel.EVERYONE);
            when(privacy.settingsOf(org.mockito.ArgumentMatchers.<UUID>anyCollection()))
                    .thenReturn(Map.of(visible, settings, hidden, settings));
            when(socialGraph.relationships(eq(viewerId), any())).thenReturn(Map.of(
                    visible, Relationship.none(viewerId, visible), hidden, Relationship.none(viewerId, hidden)));
            // The hidden account has blocked the viewer: the fallback must apply the same gate as an index hit.
            when(evaluator.evaluateProfile(any(), any(), any(), any())).thenAnswer(inv -> {
                AccountDirectory.Account candidate = inv.getArgument(1);
                return candidate.userId().equals(hidden)
                        ? PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "b")
                        : PrivacyDecision.allow();
            });
        }

        @Test
        @DisplayName("falls back to identity's handle prefix, gated, and marked degraded")
        void fallsBack() {
            indexDown();

            SearchResults results = service(null).suggestUsers(viewer(), "As", 8);

            assertThat(results.degraded()).isTrue();
            assertThat(results.results()).extracting(SearchResults.Hit::id).containsExactly(visible);
            assertThat(results.results().getFirst().handle()).isEqualTo("asha");
            // The index read and the fallback each ran in a read-only transaction of their own.
            verify(transactions, times(2)).getTransaction(any());
        }

        @Test
        @DisplayName("each failed index query is reported to the health indicator")
        void feedsHealth() {
            indexDown();
            SearchService service = service(null);

            for (int i = 0; i < SearchHealth.MIN_FAILURES; i++) {
                service.suggestUsers(viewer(), "as", 8);
            }

            assertThat(health.degraded()).isTrue();
        }

        @Test
        @DisplayName("a failure that is not the database being down is not masked by the fallback")
        void onlyInfrastructureFailuresFallBack() {
            when(documents.suggestHandles(anyString(), any(), anyInt())).thenThrow(new IllegalStateException("bug"));

            assertThatThrownBy(() -> service(null).suggestUsers(viewer(), "as", 8))
                    .isInstanceOf(IllegalStateException.class);
            verify(accounts, never()).findActiveByHandlePrefix(anyString(), anyInt());
            assertThat(health.degraded()).isFalse();
        }

        @Test
        @DisplayName("a working index is not degraded and records a success")
        void healthyPath() {
            when(documents.suggestHandles(anyString(), any(), anyInt())).thenReturn(List.of());

            SearchResults results = service(null).suggestUsers(viewer(), "as", 8);

            assertThat(results.degraded()).isFalse();
            verify(accounts, never()).findActiveByHandlePrefix(anyString(), anyInt());
        }
    }

    @Nested
    @DisplayName("GET /search/trending cache")
    class TrendingCache {

        private final InMemoryCache store = new InMemoryCache(new ObjectMapper().findAndRegisterModules(), CLOCK);

        @Test
        @DisplayName("the list is read once per (scope, limit), then served from the cache")
        void hitAfterMiss() {
            when(trending.findGlobal(any(Limit.class))).thenReturn(List.of(new TrendingEntity(Uuid7.generate(),
                    TrendingEntity.Scope.GLOBAL, null, "monsoon", null, null, 40, 2.5f, NOW)));
            SearchService service = service(store);

            SearchService.Trending first = service.trending(null, 10);
            SearchService.Trending second = service.trending("", 10);

            assertThat(second).isEqualTo(first);
            assertThat(first.terms()).extracting(SearchService.TrendingTerm::term).containsExactly("monsoon");
            verify(trending, times(1)).findGlobal(any(Limit.class));
            assertThat(store.get(CacheNamespace.TRENDING,
                    com.nexora.platform.cache.CacheKey.of("search", "GLOBAL", "10"), SearchService.Trending.class))
                    .isPresent();
        }

        @Test
        @DisplayName("a country is keyed upper-cased; anything that is not a country is read uncached")
        void countryKeys() {
            when(trending.findForCountry(anyString(), any(Limit.class))).thenReturn(List.of());
            when(trending.lastComputedAt()).thenReturn(Optional.of(NOW));
            SearchService service = service(store);

            service.trending("in", 10);
            service.trending("IN", 10);
            verify(trending, times(1)).findForCountry(eq("IN"), any(Limit.class));

            service.trending("a:b", 10);
            service.trending("a:b", 10);
            verify(trending, times(2)).findForCountry(eq("A:B"), any(Limit.class));
        }

        @Test
        @DisplayName("TrendingWorker evicts the cached lists after a successful replacement, and only then")
        void workerRefreshes() {
            HashtagInsights hashtags = Mockito.mock(HashtagInsights.class);
            CachePort cache = Mockito.mock(CachePort.class);
            TrendingWorker worker = new TrendingWorker(hashtags, trending, transactions, CLOCK, cache);

            worker.run();
            verify(cache, times(1)).evictNamespace(CacheNamespace.TRENDING);

            when(hashtags.hashtagAuthorCounts(any(), any(), anyInt())).thenThrow(new IllegalStateException("db"));
            worker.run();
            verify(cache, times(1)).evictNamespace(CacheNamespace.TRENDING);
        }

        @Test
        @DisplayName("a failed refresh leaves the TTL to bound staleness and does not fail the worker")
        void refreshFailureIsLogged() {
            CachePort cache = Mockito.mock(CachePort.class);
            doThrow(new CachePort.CacheEvictionFailedException("down", null))
                    .when(cache).evictNamespace(CacheNamespace.TRENDING);

            new TrendingWorker(Mockito.mock(HashtagInsights.class), trending, transactions, CLOCK, cache).run();

            verify(cache).evictNamespace(CacheNamespace.TRENDING);
        }
    }

    private NexoraPrincipal viewer() {
        return new NexoraPrincipal(viewerId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }

    private static AccountDirectory.Account account(UUID id, String handle) {
        return new AccountDirectory.Account(id, handle, handle, NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", "IN", false, false);
    }
}
