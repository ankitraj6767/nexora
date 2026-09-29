package com.nexora.creators.domain;

import com.nexora.comments.api.CommentActivity;
import com.nexora.creators.api.CreatorEngagementSeries;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.CreatorContent;
import com.nexora.reactions.api.ReactionActivity;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** {@code GET /creators/me/engagement/series}: the caller's own posts, the window, and the post ceiling. */
@DisplayName("creator engagement series")
class CreatorEngagementServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T15:00:00Z");
    private static final LocalDate TODAY = LocalDate.of(2026, 9, 18);

    private final CreatorContent content = Mockito.mock(CreatorContent.class);
    private final ReactionActivity reactions = Mockito.mock(ReactionActivity.class);
    private final CommentActivity comments = Mockito.mock(CommentActivity.class);
    private final CreatorEngagementService service = new CreatorEngagementService(content, reactions, comments,
            Clock.fixed(NOW, ZoneOffset.UTC));

    private final UUID me = Uuid7.generate();
    private final NexoraPrincipal actor = new NexoraPrincipal(me, Uuid7.generate(), Set.of(), Set.of(),
            NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
            Set.of("pwd"), null, null, "en", "IN");

    @Test
    @DisplayName("reads the caller's own posts and impressions, over a window ending today")
    void ownPosts() {
        UUID post = Uuid7.generate();
        when(content.recentOwnPostIds(eq(me), anyInt())).thenReturn(List.of(post));
        when(reactions.dailyOnPosts(any(), any(), any())).thenReturn(Map.of(TODAY, 3L));
        when(comments.publishedDailyOnPosts(any(), any(), any())).thenReturn(Map.of(TODAY.minusDays(1), 2L));
        when(content.sharesByDay(any(), any(), any())).thenReturn(Map.of());
        when(content.impressionsByDay(any(), any(), any())).thenReturn(Map.of(TODAY, 40L));

        CreatorEngagementSeries series = service.forCaller(actor, 7);

        LocalDate from = TODAY.minusDays(6);
        verify(content).recentOwnPostIds(me, CreatorContent.MAX_POSTS);
        verify(reactions).dailyOnPosts(List.of(post), from, TODAY);
        verify(comments).publishedDailyOnPosts(List.of(post), from, TODAY);
        verify(content).sharesByDay(List.of(post), from, TODAY);
        verify(content).impressionsByDay(me, from, TODAY);
        assertThat(series.days()).hasSize(7);
        assertThat(series.to()).isEqualTo(TODAY);
        assertThat(series.totals().reactions()).isEqualTo(3);
        assertThat(series.totals().comments()).isEqualTo(2);
        assertThat(series.totals().impressions()).isEqualTo(40);
        assertThat(series.postsCovered()).isEqualTo(1);
        assertThat(series.postsTruncated()).isFalse();
    }

    @Test
    @DisplayName("defaults to 30 days and clamps to 90")
    void window() {
        when(content.recentOwnPostIds(eq(me), anyInt())).thenReturn(List.of());

        assertThat(service.forCaller(actor, null).days()).hasSize(30);
        assertThat(service.forCaller(actor, 0).days()).hasSize(30);
        assertThat(service.forCaller(actor, 1_000).days()).hasSize(90);
    }

    @Test
    @DisplayName("says so when the post set reached the ceiling")
    void truncated() {
        List<UUID> many = Collections.nCopies(CreatorContent.MAX_POSTS, Uuid7.generate());
        when(content.recentOwnPostIds(eq(me), anyInt())).thenReturn(many);

        CreatorEngagementSeries series = service.forCaller(actor, 1);

        assertThat(series.postsTruncated()).isTrue();
        assertThat(series.postsCovered()).isEqualTo(CreatorContent.MAX_POSTS);
    }
}
