package com.nexora.feed.domain;

import com.nexora.feed.api.DiscoverCandidates;
import com.nexora.feed.api.FeedKind;
import com.nexora.feed.infrastructure.NegativeSignalRepository;
import com.nexora.feed.infrastructure.PullAuthorRepository;
import com.nexora.feed.infrastructure.SeenMarkerRepository;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostCandidates;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("feed: discover uses recommended posts, and falls back to its velocity window on failure")
class DiscoverRecommendedFallbackTest {

    private static final Instant NOW = Instant.parse("2026-05-01T12:00:00Z");

    private final PostFeedHydration hydration = Mockito.mock(PostFeedHydration.class);
    private final PostCandidates postCandidates = Mockito.mock(PostCandidates.class);
    private final FeedExperimentRecorder experiment = Mockito.mock(FeedExperimentRecorder.class);
    private final DiscoverCandidates recommended = Mockito.mock(DiscoverCandidates.class);
    private final NexoraPrincipal viewer = new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(),
            Set.of(Role.USER), Set.of(), NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    private FeedService service;

    @SuppressWarnings("unchecked")
    @BeforeEach
    void wire() {
        ObjectProvider<DiscoverCandidates> source = Mockito.mock(ObjectProvider.class);
        when(source.getIfAvailable()).thenReturn(recommended);
        when(hydration.hydrate(any(), any())).thenReturn(List.of());
        FeedConversationModel conversations = Mockito.mock(FeedConversationModel.class);
        when(conversations.current()).thenReturn(FeedConversationModel.Snapshot.EMPTY);
        service = new FeedService(Mockito.mock(TimelineEntryRepository.class),
                Mockito.mock(PullAuthorRepository.class), Mockito.mock(NegativeSignalRepository.class),
                Mockito.mock(SeenMarkerRepository.class), Mockito.mock(PostAccess.class), hydration,
                Mockito.mock(SocialGraph.class), Mockito.mock(PrivacyDecisionService.class),
                Mockito.mock(ContentSafety.class), new FeedRanker(PropertiesFixture.defaults()),
                Mockito.mock(RateLimiter.class), PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC),
                postCandidates, Mockito.mock(com.nexora.posts.api.HashtagFollows.class),
                Mockito.mock(com.nexora.profiles.api.InterestProfile.class),
                Mockito.mock(com.nexora.moderation.api.ReachLimits.class),
                Mockito.mock(com.nexora.communities.api.CommunityAccess.class),
                Mockito.mock(ObjectProvider.class), Mockito.mock(RankingVariantSelector.class), experiment,
                conversations, Mockito.mock(ObjectProvider.class), null, source);
    }

    @Test
    @DisplayName("the pipeline's ids are hydrated in order, with its cursor and ranking version")
    void usesRecommendedPosts() {
        List<UUID> ids = List.of(UUID.randomUUID(), UUID.randomUUID());
        Instant cursor = NOW.minus(Duration.ofHours(2));
        when(recommended.select(eq(viewer), any(), anyInt()))
                .thenReturn(new DiscoverCandidates.Selection(ids, cursor, 3));

        FeedService.Page page = service.read(viewer, FeedKind.DISCOVER, null, 20);

        verify(hydration).hydrate(viewer, ids);
        assertThat(page.nextCursor()).isEqualTo(cursor);
        assertThat(page.rankingVersion()).isEqualTo(3);
        verify(postCandidates, never()).discoverPosts(any(), any(), anyInt());
        verify(experiment, never()).discoverFallback();
    }

    @Test
    @DisplayName("a pipeline failure serves the velocity window, and is counted")
    void fallsBackOnFailure() {
        when(recommended.select(any(), any(), anyInt())).thenThrow(new IllegalStateException("graph down"));
        when(postCandidates.discoverPosts(any(), any(), anyInt())).thenReturn(List.of());

        FeedService.Page page = service.read(viewer, FeedKind.DISCOVER, null, 20);

        verify(experiment).discoverFallback();
        verify(postCandidates).discoverPosts(any(), any(), anyInt());
        assertThat(page.rankingVersion()).isEqualTo(DiscoverRanker.VERSION);
    }

    @Test
    @DisplayName("a switched-off pipeline (null selection) serves the velocity window without counting a fallback")
    void switchedOff() {
        when(recommended.select(any(), any(), anyInt())).thenReturn(null);
        when(postCandidates.discoverPosts(any(), any(), anyInt())).thenReturn(List.of());

        service.read(viewer, FeedKind.DISCOVER, null, 20);

        verify(postCandidates).discoverPosts(any(), any(), anyInt());
        verify(experiment, never()).discoverFallback();
    }
}
