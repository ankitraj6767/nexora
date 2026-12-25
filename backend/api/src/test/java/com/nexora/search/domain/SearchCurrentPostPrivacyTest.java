package com.nexora.search.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.PostAccess;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.privacy.api.PrivacyDecisionService;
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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("search revalidates indexed posts before returning any snippet")
class SearchCurrentPostPrivacyTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    private final UUID author = UUID.randomUUID();
    private final UUID viewer = UUID.randomUUID();
    private final UUID visible = UUID.randomUUID();
    private final UUID narrowed = UUID.randomUUID();
    private final UUID edited = UUID.randomUUID();
    private final UUID deleted = UUID.randomUUID();
    private final UUID wrongOwner = UUID.randomUUID();

    private final SearchDocumentRepository documents = mock(SearchDocumentRepository.class);
    private final PostAccess posts = mock(PostAccess.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
    private final SocialGraph socialGraph = mock(SocialGraph.class);
    private final ContentSafety safety = mock(ContentSafety.class);
    private final SearchService search = new SearchService(documents, mock(RecentQueryRepository.class),
            mock(QueryLogRepository.class), mock(TrendingRepository.class), privacy,
            new VisibilityEvaluator(), accounts, socialGraph, safety, posts,
            mock(ProfileDirectory.class), mock(RateLimiter.class),
            Clock.fixed(NOW, ZoneOffset.UTC), PropertiesFixture.defaults(), mock(SignedCursor.class));

    @BeforeEach
    void fixture() {
        // The async index is deliberately stale: every item claims PUBLIC, and it still matches an
        // edited-away phrase, a deleted row and a document whose owner does not match the source.
        when(documents.searchPostsByRelevance(anyString(), any(), any(), any(), anyString(),
                anyBoolean(), anyDouble(), anyString(), anyInt())).thenReturn(List.of(
                document(visible), document(narrowed), document(edited), document(deleted), document(wrongOwner)));
        when(posts.currentSearchCandidates(List.of(visible, narrowed, edited, deleted, wrongOwner)))
                .thenReturn(Map.of(
                        visible, source(visible, "fixture public text", "PUBLIC"),
                        narrowed, source(narrowed, "fixture public text", "FRIENDS"),
                        edited, source(edited, "replacement", "PUBLIC"),
                        wrongOwner, new PostAccess.SearchCandidate(wrongOwner, UUID.randomUUID(),
                                "fixture public text", "PUBLIC")));
        when(accounts.findAllById(Set.of(author))).thenReturn(List.of(new AccountDirectory.Account(
                author, "synthetic-author", "Synthetic author", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", "IN", false, false)));
        when(privacy.settingsOf(Set.of(author))).thenReturn(Map.of(author, PrivacySettings.defaults(author, false)));
        when(socialGraph.relationships(null, Set.of(author))).thenReturn(Map.of(author, Relationship.anonymous(author)));
    }

    @Test
    void anonymousSearchWithholdsNarrowedEditedMissingAndMisattributedResults() {
        SearchResults results = search.searchPosts(NexoraPrincipal.anonymous(), "fixture", 10);

        assertThat(results.results()).extracting(SearchResults.Hit::id).containsExactly(visible);
        assertThat(results.results().getFirst().snippet()).isEqualTo("fixture public text");
        verify(posts).currentSearchCandidates(List.of(visible, narrowed, edited, deleted, wrongOwner));
    }

    @Test
    void liveFriendshipStillPermitsFriendsOnlyPostsAndBlockOverridesItImmediately() {
        var principal = new NexoraPrincipal(viewer, UUID.randomUUID(), Set.of(Role.USER), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        when(socialGraph.relationships(viewer, Set.of(author))).thenReturn(Map.of(author,
                new Relationship(viewer, author, false, false, false, false, true, false, false, false, 0)));

        assertThat(search.searchPosts(principal, "fixture", 10).results())
                .extracting(SearchResults.Hit::id).containsExactly(visible, narrowed);

        when(socialGraph.relationships(viewer, Set.of(author))).thenReturn(Map.of(author,
                new Relationship(viewer, author, false, true, false, false, true, false, false, false, 0)));
        assertThat(search.searchPosts(principal, "fixture", 10).results()).isEmpty();
    }

    @Test
    void videoAndCombinedSearchShareTheCurrentSourceGate() {
        var filters = new SearchFilters.PostFilters(null, null, SearchFilters.Media.VIDEO,
                SearchFilters.Sort.RELEVANT);
        assertThat(search.searchVideos(NexoraPrincipal.anonymous(), "fixture", 10, null, filters).results())
                .extracting(SearchResults.Hit::id).containsExactly(visible);
        assertThat(search.searchAll(NexoraPrincipal.anonymous(), "fixture", 10).results())
                .extracting(SearchResults.Hit::id).containsExactly(visible);
    }

    private SearchDocumentEntity document(UUID id) {
        var document = SearchDocumentEntity.forPost(id, author, "fixture public text", "PUBLIC", null,
                "en", 0, NOW, NOW);
        document.refreshMediaKind("VIDEO");
        return document;
    }

    private PostAccess.SearchCandidate source(UUID id, String body, String audience) {
        return new PostAccess.SearchCandidate(id, author, body, audience);
    }
}
