package com.nexora.creators.domain;

import com.nexora.comments.api.CommentActivity;
import com.nexora.creators.api.CreatorEngagementSeries;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.CreatorContent;
import com.nexora.reactions.api.ReactionActivity;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

/**
 * The creator engagement chart: per-day reactions, comments, shares and impressions on the caller's own posts.
 *
 * <h2>Where each number comes from</h2>
 * Four modules, each through its {@code api} port, because each owns its table: reactions ({@code reactions}),
 * comments ({@code comments}), reposts and quotes and the impression counter ({@code posts}). The post set for the
 * first three is the caller's most recent live posts from {@link CreatorContent} — the session's own account, never
 * a parameter, so the ports' "authorizes nothing" contract is kept by construction.
 *
 * <p>Owner-only and counts only, like the follower series beside it. Nothing names who engaged.
 */
@Service
public class CreatorEngagementService {

    /** Default window, matching the follower chart's "last 30 days" so the two read side by side. */
    static final int DEFAULT_DAYS = 30;

    /** Same ceiling as the follower series and the dashboard: a chart, not an archive. */
    static final int MAX_DAYS = 90;

    private final CreatorContent content;
    private final ReactionActivity reactions;
    private final CommentActivity comments;
    private final Clock clock;

    public CreatorEngagementService(CreatorContent content, ReactionActivity reactions, CommentActivity comments,
                                    Clock clock) {
        this.content = content;
        this.reactions = reactions;
        this.comments = comments;
        this.clock = clock;
    }

    /**
     * @param days window length; defaults to {@value #DEFAULT_DAYS} and is clamped to {@code 1..}{@value #MAX_DAYS}
     *             rather than refused, the same way every other creator window clamps
     */
    @Transactional(readOnly = true)
    public CreatorEngagementSeries forCaller(NexoraPrincipal actor, Integer days) {
        int window = days == null || days <= 0 ? DEFAULT_DAYS : Math.min(days, MAX_DAYS);
        LocalDate today = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
        LocalDate from = today.minusDays(window - 1L);

        UUID me = actor.userId();
        List<UUID> posts = content.recentOwnPostIds(me, CreatorContent.MAX_POSTS);
        // At the ceiling there may be older posts whose activity is not counted; the response says so.
        boolean truncated = posts.size() >= CreatorContent.MAX_POSTS;

        return EngagementSeriesAssembler.assemble(from, today, posts.size(), truncated,
                reactions.dailyOnPosts(posts, from, today),
                comments.publishedDailyOnPosts(posts, from, today),
                content.sharesByDay(posts, from, today),
                content.impressionsByDay(me, from, today));
    }
}
