package com.nexora.posts.api;

import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * An author's own content, for their own creator surfaces: which posts are theirs, and per-day counts over them.
 *
 * <p>One caller: {@code creators}, for {@code GET /creators/me/engagement/series} and the cross-post held-comment
 * queue. Both need "the caller's posts" and nothing outside {@code posts} may query {@code posts_*}
 * ({@code MODULE_BOUNDARIES.md} rule 1).
 *
 * <h2>Only ever for the session's own account</h2>
 * {@link PagePerformance} can take any page id because every page post is public. An account's posts are not —
 * a followers-only post's existence is itself private — so this port is safe only when {@code authorId} is the
 * caller's own id, read from the session. It takes an id rather than a principal because the answer is the same
 * whoever asks, and the one thing that matters (that it is the author asking) is the caller's to guarantee, the
 * way {@code /creators/me} guarantees it by having no id in its paths. Every figure is an aggregate count: no
 * viewer, reactor or commenter is ever named.
 *
 * <p>"Own content" is every live, published post whose {@code author_id} is the account — including posts it
 * published as a page, since that is the set {@code GET /posts/mine} lists and the set whose comment queue the
 * account moderates ({@code comments} authorizes on the post's author).
 */
public interface CreatorContent {

    /** The most posts one series or queue read covers. Bounded because each is one query over a post-id set. */
    int MAX_POSTS = 500;

    /**
     * The author's live published posts, newest first.
     *
     * @param limit clamped to {@code 1..}{@link #MAX_POSTS}
     */
    List<UUID> recentOwnPostIds(UUID authorId, int limit);

    /**
     * Reposts and quotes of {@code postIds} published on each UTC day in {@code [from, to]}, live ones only. Days
     * with none are absent.
     */
    Map<LocalDate, Long> sharesByDay(Collection<UUID> postIds, LocalDate from, LocalDate to);

    /**
     * Impressions counted on each UTC day in {@code [from, to]} across every post by the author (V1071
     * {@code posts_impression_daily}). Days with none are absent — including every day before V1071, when no
     * per-day history was kept.
     */
    Map<LocalDate, Long> impressionsByDay(UUID authorId, LocalDate from, LocalDate to);
}
