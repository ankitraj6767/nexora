package com.nexora.feed.domain;

import com.nexora.feed.api.FeedKind;
import com.nexora.feed.infrastructure.NegativeSignalRepository;
import com.nexora.feed.infrastructure.PullAuthorRepository;
import com.nexora.feed.infrastructure.SeenMarkerRepository;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.MutedKeywordFilter;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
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

@DisplayName("feed: keyword mutes on home, following and friends")
class FeedKeywordMuteTest {

    private static final Instant NOW = Instant.parse("2026-05-01T12:00:00Z");

    private final TimelineEntryRepository timeline = Mockito.mock(TimelineEntryRepository.class);
    private final PullAuthorRepository pullAuthors = Mockito.mock(PullAuthorRepository.class);
    private final NegativeSignalRepository negativeSignals = Mockito.mock(NegativeSignalRepository.class);
    private final SeenMarkerRepository seenMarkers = Mockito.mock(SeenMarkerRepository.class);
    private final PostFeedHydration hydration = Mockito.mock(PostFeedHydration.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final FeedConversationModel conversations = Mockito.mock(FeedConversationModel.class);
    private final MutedKeywordFilter filter = Mockito.mock(MutedKeywordFilter.class);
    private final RankingVariantSelector variants = Mockito.mock(RankingVariantSelector.class);

    private final UUID viewerId = UUID.randomUUID();
    private final NexoraPrincipal viewer = new NexoraPrincipal(viewerId, UUID.randomUUID(), Set.of(Role.USER),
            Set.of(), NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    private final UUID author = UUID.randomUUID();
    private FeedService service;

    @SuppressWarnings("unchecked")
    @BeforeEach
    void wire() {
        ObjectProvider<MutedKeywordFilter> filters = Mockito.mock(ObjectProvider.class);
        when(filters.getIfAvailable()).thenReturn(filter);
        when(conversations.current()).thenReturn(FeedConversationModel.Snapshot.EMPTY);
        when(socialGraph.friendIds(eq(viewerId), anyInt())).thenReturn(List.of(author));
        when(socialGraph.activeFolloweeIdsByReach(eq(viewerId), anyInt())).thenReturn(List.of(author));
        when(hydration.hydrate(any(), any())).thenReturn(List.of());
        service = new FeedService(timeline, pullAuthors, negativeSignals, seenMarkers,
                Mockito.mock(PostAccess.class), hydration, socialGraph, Mockito.mock(PrivacyDecisionService.class),
                Mockito.mock(ContentSafety.class), new FeedRanker(PropertiesFixture.defaults()),
                Mockito.mock(RateLimiter.class), PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC),
                Mockito.mock(com.nexora.posts.api.PostCandidates.class),
                Mockito.mock(com.nexora.posts.api.HashtagFollows.class),
                Mockito.mock(com.nexora.profiles.api.InterestProfile.class),
                Mockito.mock(com.nexora.moderation.api.ReachLimits.class),
                Mockito.mock(com.nexora.communities.api.CommunityAccess.class),
                Mockito.mock(ObjectProvider.class), variants, Mockito.mock(FeedExperimentRecorder.class),
                conversations, filters);
    }

    private List<TimelineEntryEntity> entries(int n) {
        List<TimelineEntryEntity> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            out.add(new TimelineEntryEntity(viewerId, UUID.randomUUID(), author,
                    NOW.minus(Duration.ofMinutes(i + 1)), TimelineEntryEntity.Source.FRIEND, NOW));
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    private List<UUID> hydrated() {
        ArgumentCaptor<List<UUID>> ids = ArgumentCaptor.forClass(List.class);
        verify(hydration).hydrate(any(), ids.capture());
        return ids.getValue();
    }

    @Test
    @DisplayName("friends: a muted post is dropped before hydration and the next one takes its place")
    void friends() {
        List<TimelineEntryEntity> rows = entries(6);
        when(timeline.findByAuthors(eq(viewerId), any(), any(), any())).thenReturn(rows);
        UUID muted = rows.get(1).getPostId();
        when(filter.mutedAmong(eq(viewerId), any())).thenReturn(Set.of(muted));

        service.read(viewer, FeedKind.FRIENDS, null, 3);

        assertThat(hydrated()).containsExactly(rows.get(0).getPostId(), rows.get(2).getPostId(),
                rows.get(3).getPostId());
    }

    @Test
    @DisplayName("following: same filter, same order")
    void following() {
        List<TimelineEntryEntity> rows = entries(4);
        when(timeline.findByAuthors(eq(viewerId), any(), any(), any())).thenReturn(rows);
        when(filter.mutedAmong(eq(viewerId), any())).thenReturn(Set.of(rows.get(0).getPostId()));

        service.read(viewer, FeedKind.FOLLOWING, null, 10);

        assertThat(hydrated()).containsExactly(rows.get(1).getPostId(), rows.get(2).getPostId(),
                rows.get(3).getPostId());
    }

    @Test
    @DisplayName("home: ranked candidates are filtered, and the filter is asked about a bounded window")
    @SuppressWarnings("unchecked")
    void homeBounded() {
        List<TimelineEntryEntity> rows = entries(300);
        when(timeline.findChronological(eq(viewerId), any(), any())).thenReturn(rows);
        when(pullAuthors.findAuthorIds(viewerId)).thenReturn(List.of());
        UUID muted = rows.get(0).getPostId();
        when(filter.mutedAmong(eq(viewerId), any())).thenReturn(Set.of(muted));

        service.read(viewer, FeedKind.HOME, null, 50);

        List<UUID> served = hydrated();
        assertThat(served).hasSize(50).doesNotContain(muted);
        ArgumentCaptor<Collection<UUID>> asked = ArgumentCaptor.forClass(Collection.class);
        verify(filter).mutedAmong(eq(viewerId), asked.capture());
        assertThat(asked.getValue()).hasSizeLessThanOrEqualTo(MutedKeywordFilter.MAX_POSTS_PER_CALL);
    }

    @Test
    @DisplayName("fails open: a mute-list outage serves the page unfiltered rather than failing it")
    void failsOpen() {
        List<TimelineEntryEntity> rows = entries(3);
        when(timeline.findByAuthors(eq(viewerId), any(), any(), any())).thenReturn(rows);
        when(filter.mutedAmong(eq(viewerId), any())).thenThrow(new IllegalStateException("down"));

        service.read(viewer, FeedKind.FRIENDS, null, 10);

        assertThat(hydrated()).hasSize(3);
    }

    @Test
    @DisplayName("a window of only muted posts pages on instead of ending the feed")
    void allMutedPagesOn() {
        List<TimelineEntryEntity> rows = entries(9);
        when(timeline.findByAuthors(eq(viewerId), any(), any(), any())).thenReturn(rows);
        when(filter.mutedAmong(eq(viewerId), any())).thenReturn(
                Set.copyOf(rows.stream().map(TimelineEntryEntity::getPostId).toList()));

        FeedService.Page page = service.read(viewer, FeedKind.FRIENDS, null, 3);

        assertThat(page.items()).isEmpty();
        assertThat(page.nextCursor()).isEqualTo(rows.get(8).getPostCreatedAt());
    }

    @Test
    @DisplayName("discover is not keyword-filtered by this change")
    void discoverUntouched() {
        service.read(viewer, FeedKind.DISCOVER, null, 10);
        verify(filter, never()).mutedAmong(any(), any());
    }
}
