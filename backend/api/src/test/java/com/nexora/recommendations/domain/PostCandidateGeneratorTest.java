package com.nexora.recommendations.domain;

import com.nexora.comments.api.CommentedPosts;
import com.nexora.communities.api.CommunityAccess;
import com.nexora.feed.api.FeedNegativeSignals;
import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.moderation.api.ReachLimits;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.HashtagFollows;
import com.nexora.posts.api.MutedKeywordFilter;
import com.nexora.posts.api.PostCandidates;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.api.TelemetryConsent;
import com.nexora.reactions.api.ReactedPosts;
import com.nexora.recommendations.api.RecommendationView;
import com.nexora.recommendations.domain.PostRecommendationRanker.Source;
import com.nexora.recommendations.infrastructure.ImpressionRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("recommendations: recommended posts pipeline")
class PostCandidateGeneratorTest {

    private static final Instant NOW = Instant.parse("2026-05-01T12:00:00Z");

    private final PostCandidates posts = Mockito.mock(PostCandidates.class);
    private final SocialGraph graph = Mockito.mock(SocialGraph.class);
    private final CommunityAccess communities = Mockito.mock(CommunityAccess.class);
    private final HashtagFollows hashtagFollows = Mockito.mock(HashtagFollows.class);
    private final ReactedPosts reacted = Mockito.mock(ReactedPosts.class);
    private final CommentedPosts commented = Mockito.mock(CommentedPosts.class);
    private final FeedNegativeSignals negative = Mockito.mock(FeedNegativeSignals.class);
    private final ImpressionRepository impressions = Mockito.mock(ImpressionRepository.class);
    private final ContentSafety safety = Mockito.mock(ContentSafety.class);
    private final ReachLimits reachLimits = Mockito.mock(ReachLimits.class);
    private final MutedKeywordFilter muted = Mockito.mock(MutedKeywordFilter.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final TelemetryConsent consent = Mockito.mock(TelemetryConsent.class);
    private final ContentLanguagePreferences languages = Mockito.mock(ContentLanguagePreferences.class);

    private final UUID viewerId = UUID.randomUUID();
    private final NexoraPrincipal adult = principal(NexoraPrincipal.AgeBand.ADULT_18_PLUS);
    private PostCandidateGenerator generator;

    private NexoraPrincipal principal(NexoraPrincipal.AgeBand band) {
        return new NexoraPrincipal(viewerId, UUID.randomUUID(), Set.of(Role.USER), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1, band, Set.of("pwd"), null, null,
                "en", "IN");
    }

    @SuppressWarnings("unchecked")
    @BeforeEach
    void wire() {
        ObjectProvider<MutedKeywordFilter> filters = Mockito.mock(ObjectProvider.class);
        when(filters.getIfAvailable()).thenReturn(muted);
        ObjectProvider<ContentLanguagePreferences> languageProvider = Mockito.mock(ObjectProvider.class);
        when(languageProvider.getIfAvailable()).thenReturn(languages);
        when(languages.of(any())).thenReturn(ContentLanguagePreferences.Preferences.NONE);
        generator = new PostCandidateGenerator(posts, graph, communities, hashtagFollows, reacted, commented,
                negative, impressions, safety, reachLimits, filters, privacy, consent, languageProvider,
                PostRecommendationProperties.defaults(), Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private static PostCandidates.Candidate post(UUID author, int minutesAgo, int reactions) {
        return new PostCandidates.Candidate(UUID.randomUUID(), author, NOW.minus(Duration.ofMinutes(minutesAgo)),
                reactions, 0, 0, null);
    }

    private void global(PostCandidates.Candidate... rows) {
        when(posts.discoverPosts(any(), any(), anyInt())).thenReturn(List.of(rows));
    }

    private void personalisationGranted() {
        when(consent.verify(viewerId, ConsentPurpose.PERSONALISATION))
                .thenReturn(new TelemetryConsent.Verdict(true, TelemetryConsent.Reason.GRANTED_EXPLICITLY, null));
    }

    private void sensitiveFilter(boolean on) {
        when(privacy.settingsOf(viewerId)).thenReturn(new PrivacySettings(viewerId,
                Map.of(PrivacySetting.SENSITIVE_CONTENT_FILTER, on), Set.of(), false));
    }

    private List<UUID> ids(PostCandidateGenerator.Result result) {
        return result.postIds();
    }

    private static Relationship relationship(UUID viewer, UUID target, boolean follows, boolean friends,
                                             boolean blocked, boolean muted, boolean restrictsViewer) {
        return new Relationship(viewer, target, false, blocked, follows, false, friends, false, muted,
                restrictsViewer, -1);
    }

    private static ContentSafety.Label label(boolean hides, boolean interstitial, boolean adult) {
        return new ContentSafety.Label("TEST", hides, interstitial, adult, List.of(), null);
    }

    // ------------------------------------------------------------------ exclusions

    @Nested
    @DisplayName("exclusions, each on its own")
    class Exclusions {

        private final UUID stranger = UUID.randomUUID();
        private final PostCandidates.Candidate kept = post(stranger, 5, 3);

        @Test
        @DisplayName("the viewer's own posts")
        void ownPosts() {
            PostCandidates.Candidate own = post(viewerId, 1, 50);
            global(own, kept);
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(kept.postId());
        }

        @Test
        @DisplayName("followed and befriended authors (they belong to Home and Following)")
        void followedAuthors() {
            UUID followed = UUID.randomUUID();
            UUID friend = UUID.randomUUID();
            PostCandidates.Candidate a = post(followed, 1, 50);
            PostCandidates.Candidate b = post(friend, 2, 50);
            global(a, b, kept);
            when(graph.relationships(eq(viewerId), anyCollection())).thenReturn(Map.of(
                    followed, relationship(viewerId, followed, true, false, false, false, false),
                    friend, relationship(viewerId, friend, false, true, false, false, false)));
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(kept.postId());
        }

        @Test
        @DisplayName("blocked either way, muted, restricted by the viewer, restricting the viewer")
        void graphControls() {
            UUID blockedRel = UUID.randomUUID();
            UUID blockedBatch = UUID.randomUUID();
            UUID mutedAuthor = UUID.randomUUID();
            UUID restrictedByViewer = UUID.randomUUID();
            UUID restrictsViewer = UUID.randomUUID();
            global(post(blockedRel, 1, 9), post(blockedBatch, 1, 9), post(mutedAuthor, 1, 9),
                    post(restrictedByViewer, 1, 9), post(restrictsViewer, 1, 9), kept);
            when(graph.relationships(eq(viewerId), anyCollection())).thenReturn(Map.of(
                    blockedRel, relationship(viewerId, blockedRel, false, false, true, false, false),
                    mutedAuthor, relationship(viewerId, mutedAuthor, false, false, false, true, false),
                    restrictsViewer, relationship(viewerId, restrictsViewer, false, false, false, false, true)));
            when(graph.blockedAmong(eq(viewerId), anyCollection())).thenReturn(Set.of(blockedBatch));
            when(graph.restrictedByOwnerAmong(eq(viewerId), anyCollection())).thenReturn(Set.of(restrictedByViewer));
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(kept.postId());
        }

        @Test
        @DisplayName("hidden posts, hidden authors, not-interested authors and dismissed posts")
        void negativeSignals() {
            PostCandidates.Candidate hiddenPost = post(UUID.randomUUID(), 1, 9);
            UUID hiddenAuthor = UUID.randomUUID();
            UUID notInterested = UUID.randomUUID();
            PostCandidates.Candidate dismissed = post(UUID.randomUUID(), 1, 9);
            global(hiddenPost, post(hiddenAuthor, 1, 9), post(notInterested, 1, 9), dismissed, kept);
            when(negative.hiddenPostIds(viewerId)).thenReturn(Set.of(hiddenPost.postId()));
            when(negative.hiddenAuthorIds(viewerId)).thenReturn(Set.of(hiddenAuthor));
            when(negative.notInterestedAuthorsAmong(eq(viewerId), anyCollection())).thenReturn(Set.of(notInterested));
            when(impressions.findDismissed(eq(viewerId), eq("POSTS"), any())).thenReturn(List.of(dismissed.postId()));
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(kept.postId());
        }

        @Test
        @DisplayName("keyword-muted posts (posts.api.MutedKeywordFilter)")
        void mutedKeywords() {
            PostCandidates.Candidate mutedPost = post(UUID.randomUUID(), 1, 9);
            global(mutedPost, kept);
            when(muted.mutedAmong(eq(viewerId), any())).thenReturn(Set.of(mutedPost.postId()));
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(kept.postId());
        }

        @Test
        @DisplayName("reach-limited posts")
        void reachLimited() {
            PostCandidates.Candidate limited = post(UUID.randomUUID(), 1, 9);
            global(limited, kept);
            when(reachLimits.limitedAmong(eq(ContentSafety.ContentType.POST), anyCollection()))
                    .thenReturn(Set.of(limited.postId()));
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(kept.postId());
        }

        @Test
        @DisplayName("sensitive-content filter on (the default): any labelled post")
        void labelledWithFilterOn() {
            PostCandidates.Candidate warned = post(UUID.randomUUID(), 1, 9);
            global(warned, kept);
            sensitiveFilter(true);
            when(safety.labelsFor(eq(ContentSafety.ContentType.POST), anyCollection()))
                    .thenReturn(Map.of(warned.postId(), label(false, true, false)));
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(kept.postId());
        }

        @Test
        @DisplayName("filter off, adult: a warning label is admitted, a removal never is")
        void labelledWithFilterOff() {
            PostCandidates.Candidate warned = post(UUID.randomUUID(), 1, 9);
            PostCandidates.Candidate removed = post(UUID.randomUUID(), 1, 9);
            global(warned, removed, kept);
            sensitiveFilter(false);
            when(safety.labelsFor(eq(ContentSafety.ContentType.POST), anyCollection())).thenReturn(Map.of(
                    warned.postId(), label(false, true, true),
                    removed.postId(), label(true, false, false)));
            assertThat(ids(generator.page(adult, null, 10)))
                    .containsExactlyInAnyOrder(warned.postId(), kept.postId());
        }

        @Test
        @DisplayName("a minor: every labelled post, whatever their setting says")
        void minors() {
            PostCandidates.Candidate adultOnly = post(UUID.randomUUID(), 1, 9);
            global(adultOnly, kept);
            sensitiveFilter(false);
            when(safety.labelsFor(eq(ContentSafety.ContentType.POST), anyCollection()))
                    .thenReturn(Map.of(adultOnly.postId(), label(false, false, true)));
            assertThat(ids(generator.page(principal(NexoraPrincipal.AgeBand.MINOR_13_17), null, 10)))
                    .containsExactly(kept.postId());
        }

        @Test
        @DisplayName("an unreadable settings row filters strictly")
        void unreadableSettings() {
            PostCandidates.Candidate warned = post(UUID.randomUUID(), 1, 9);
            global(warned, kept);
            when(privacy.settingsOf(viewerId)).thenThrow(new IllegalStateException("down"));
            when(safety.labelsFor(eq(ContentSafety.ContentType.POST), anyCollection()))
                    .thenReturn(Map.of(warned.postId(), label(false, true, false)));
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(kept.postId());
        }
    }

    // ------------------------------------------------------------------ personalisation

    @Nested
    @DisplayName("personalisation")
    class Personalisation {

        @Test
        @DisplayName("opted out: only global candidates, and the personal sources are never read")
        void optedOut() {
            when(consent.verify(viewerId, ConsentPurpose.PERSONALISATION)).thenReturn(
                    new TelemetryConsent.Verdict(false, TelemetryConsent.Reason.DENIED_EXPLICITLY, null));
            PostCandidates.Candidate g = post(UUID.randomUUID(), 5, 3);
            global(g);

            PostCandidateGenerator.Result result = generator.page(adult, null, 10);

            assertThat(result.personalised()).isFalse();
            assertThat(ids(result)).containsExactly(g.postId());
            verify(graph, never()).activeFolloweeIdsByReach(any(), anyInt());
            verify(hashtagFollows, never()).followedTags(any(), anyInt());
            verify(reacted, never()).recentlyReactedPostIds(any(), any(), anyInt());
            verify(commented, never()).recentlyCommentedPostIds(any(), any(), anyInt());
            verify(communities, never()).membershipsOf(any(), anyInt());
            verify(posts, never()).publicPostsByAuthors(any(), any(), any(), anyInt());
        }

        @Test
        @DisplayName("a minor is never personalised, and consent is not even asked")
        void minor() {
            global(post(UUID.randomUUID(), 5, 3));
            PostCandidateGenerator.Result result =
                    generator.page(principal(NexoraPrincipal.AgeBand.MINOR_13_17), null, 10);
            assertThat(result.personalised()).isFalse();
            verify(consent, never()).verify(any(UUID.class), any());
        }

        @Test
        @DisplayName("opted out still ranks by content language")
        void languageWithoutPersonalisation() {
            UUID a = UUID.randomUUID();
            UUID b = UUID.randomUUID();
            PostCandidates.Candidate english = new PostCandidates.Candidate(UUID.randomUUID(), a,
                    NOW.minus(Duration.ofMinutes(5)), 10, 0, 0, "en");
            PostCandidates.Candidate hindi = new PostCandidates.Candidate(UUID.randomUUID(), b,
                    NOW.minus(Duration.ofMinutes(5)), 10, 0, 0, "hi-IN");
            global(english, hindi);
            when(languages.of(viewerId)).thenReturn(new ContentLanguagePreferences.Preferences(List.of("hi"), false));
            assertThat(ids(generator.page(adult, null, 10))).containsExactly(hindi.postId(), english.postId());
        }

        @Test
        @DisplayName("friends-of-follows walks only follows whose following list the viewer may see")
        void followingListVisibility() {
            personalisationGranted();
            UUID open = UUID.randomUUID();
            UUID hidden = UUID.randomUUID();
            when(graph.activeFolloweeIdsByReach(eq(viewerId), anyInt())).thenReturn(List.of(open, hidden));
            when(privacy.settingsOf(anyCollection())).thenReturn(Map.of(
                    open, new PrivacySettings(open, Map.of(PrivacySetting.FOLLOWING_LIST_VISIBILITY,
                            PrivacyLevel.EVERYONE), Set.of(), false),
                    hidden, new PrivacySettings(hidden, Map.of(PrivacySetting.FOLLOWING_LIST_VISIBILITY,
                            PrivacyLevel.NO_ONE), Set.of(), false)));
            UUID secondDegree = UUID.randomUUID();
            when(graph.activeFolloweeIdsByReach(eq(open), anyInt())).thenReturn(List.of(secondDegree, viewerId));
            PostCandidates.Candidate fof = post(secondDegree, 10, 0);
            when(posts.publicPostsByAuthors(eq(Set.of(secondDegree)), any(), any(), anyInt()))
                    .thenReturn(List.of(fof));

            PostCandidateGenerator.Result result = generator.page(adult, null, 10);

            verify(graph, never()).activeFolloweeIdsByReach(eq(hidden), anyInt());
            assertThat(result.personalised()).isTrue();
            assertThat(result.picks()).singleElement().satisfies(pick -> {
                assertThat(pick.postId()).isEqualTo(fof.postId());
                assertThat(pick.reasonCode()).isEqualTo(RecommendationView.FOLLOWED_BY_FOLLOWING);
                assertThat(pick.reasonDetail()).isEqualTo(1);
            });
        }

        @Test
        @DisplayName("engagement tags come only from public posts (publicHashtagsOf), then drive the interest source")
        void engagementTags() {
            personalisationGranted();
            UUID reactedPost = UUID.randomUUID();
            when(reacted.recentlyReactedPostIds(eq(viewerId), any(), anyInt())).thenReturn(List.of(reactedPost));
            when(posts.publicHashtagsOf(Set.of(reactedPost))).thenReturn(Map.of(reactedPost, Set.of("cricket")));
            PostCandidates.Candidate tagged = post(UUID.randomUUID(), 10, 0);
            when(posts.publicPostsWithHashtags(eq(Set.of("cricket")), any(), any(), anyInt()))
                    .thenReturn(List.of(tagged));
            when(posts.hashtagsOf(anyCollection())).thenReturn(Map.of(tagged.postId(), Set.of("cricket")));

            PostCandidateGenerator.Result result = generator.page(adult, null, 10);

            verify(posts, never()).hashtagsOf(Set.of(reactedPost));
            assertThat(result.picks()).singleElement().satisfies(pick -> {
                assertThat(pick.source()).isEqualTo(Source.INTEREST);
                assertThat(pick.reasonCode()).isEqualTo(RecommendationView.MATCHES_INTEREST);
            });
        }

        @Test
        @DisplayName("community posts come from the viewer's own memberships")
        void communities() {
            personalisationGranted();
            UUID community = UUID.randomUUID();
            when(communities.membershipsOf(eq(viewerId), anyInt())).thenReturn(List.of(community));
            PostCandidates.Candidate inRoom = post(UUID.randomUUID(), 10, 0);
            when(posts.publicCommunityPosts(eq(List.of(community)), any(), any(), anyInt()))
                    .thenReturn(List.of(inRoom));
            assertThat(generator.page(adult, null, 10).picks()).singleElement()
                    .satisfies(pick -> assertThat(pick.reasonCode()).isEqualTo(RecommendationView.IN_YOUR_COMMUNITY));
        }
    }

    // ------------------------------------------------------------------ diversity and paging

    @Nested
    @DisplayName("diversity")
    class Diversity {

        @Test
        @DisplayName("at most two posts per author on a page")
        void perAuthorCap() {
            UUID prolific = UUID.randomUUID();
            UUID other = UUID.randomUUID();
            List<PostCandidates.Candidate> rows = new ArrayList<>();
            for (int i = 0; i < 5; i++) {
                rows.add(post(prolific, i + 1, 100));
            }
            rows.add(post(other, 30, 1));
            global(rows.toArray(PostCandidates.Candidate[]::new));

            List<PostCandidateGenerator.Pick> picks = generator.page(adult, null, 10).picks();

            assertThat(picks).filteredOn(pick -> pick.authorId().equals(prolific)).hasSize(2);
            assertThat(picks).extracting(PostCandidateGenerator.Pick::authorId).contains(other);
        }

        @Test
        @DisplayName("one source fills at most 60% while others have candidates, then backfills")
        void sourceMix() {
            List<PostCandidateGenerator.Pick> ranked = new ArrayList<>();
            for (int i = 0; i < 10; i++) {
                ranked.add(pick(Source.GLOBAL, 100 - i));
            }
            ranked.add(pick(Source.INTEREST, 10));
            ranked.add(pick(Source.INTEREST, 9));

            List<PostCandidateGenerator.Pick> page = PostCandidateGenerator.diversify(ranked, 5, 2, 0.6);

            assertThat(page).hasSize(5);
            assertThat(page).filteredOn(pick -> pick.source() == Source.GLOBAL).hasSize(3);
            assertThat(page).filteredOn(pick -> pick.source() == Source.INTEREST).hasSize(2);
            // Ranking order is kept.
            assertThat(page).isSortedAccordingTo(PostCandidateGenerator.Pick.ORDER);

            List<PostCandidateGenerator.Pick> onlyGlobal = PostCandidateGenerator.diversify(
                    ranked.subList(0, 10), 5, 2, 0.6);
            assertThat(onlyGlobal).as("backfilled when no other source has candidates").hasSize(5);
        }

        private PostCandidateGenerator.Pick pick(Source source, double score) {
            return new PostCandidateGenerator.Pick(UUID.randomUUID(), UUID.randomUUID(), NOW, score, source,
                    RecommendationView.FALLBACK_POPULAR, null);
        }
    }

    @Nested
    @DisplayName("paging")
    class Paging {

        @Test
        @DisplayName("a full source sets the page's lower edge; older candidates wait for the next page")
        void windowEdge() {
            personalisationGranted();
            UUID community = UUID.randomUUID();
            when(communities.membershipsOf(eq(viewerId), anyInt())).thenReturn(List.of(community));
            // limit 1 → each source reads 5; the community source is full, its oldest row is 5 minutes old.
            List<PostCandidates.Candidate> dense = new ArrayList<>();
            for (int i = 0; i < 5; i++) {
                dense.add(post(UUID.randomUUID(), i + 1, 0));
            }
            when(posts.publicCommunityPosts(any(), any(), any(), anyInt())).thenReturn(dense);
            PostCandidates.Candidate older = post(UUID.randomUUID(), 60, 500);
            global(older);

            PostCandidateGenerator.Result result = generator.page(adult, null, 1);

            assertThat(result.nextCursor()).isEqualTo(NOW.minus(Duration.ofMinutes(5)));
            assertThat(ids(result)).doesNotContain(older.postId());
        }

        @Test
        @DisplayName("no full source: the window is exhausted and the cursor is null")
        void exhausted() {
            global(post(UUID.randomUUID(), 5, 1));
            assertThat(generator.page(adult, null, 10).nextCursor()).isNull();
        }

        @Test
        @DisplayName("a cursor older than the lookback returns nothing")
        void beyondLookback() {
            PostCandidateGenerator.Result result = generator.page(adult, NOW.minus(Duration.ofDays(8)), 10);
            assertThat(result.picks()).isEmpty();
            assertThat(result.nextCursor()).isNull();
            verify(posts, never()).discoverPosts(any(), any(), anyInt());
        }
    }
}
