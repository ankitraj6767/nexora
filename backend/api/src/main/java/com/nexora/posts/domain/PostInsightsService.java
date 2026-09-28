package com.nexora.posts.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.posts.infrastructure.ShareBreakdownRow;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.UUID;

/**
 * Per-post insights for the post's author — {@code GET /posts/{postId}/insights}.
 *
 * <h2>Only numbers this product actually has</h2>
 * Every figure here is read from a row that exists and is maintained today. What is deliberately absent, and why,
 * is part of the contract rather than an omission:
 *
 * <ul>
 *   <li><b>Who viewed.</b> {@code impressions} and {@code uniqueViewers} are totals, and there is no route from
 *       either to a person. {@code feed} counts each newly recorded seen marker once ({@code FeedImpressionWorker},
 *       watermarked so a restart never double counts) and pushes the totals through
 *       {@code posts.api.PostImpressionSink}; the unique figure is a HyperLogLog estimate over keyed viewer hashes
 *       ({@link ViewerSketch}) that stores no id. Nothing here names an account. At very small counts an author
 *       who knows their audience can still infer more than the number says — true of any view count, and the
 *       reason these figures stay owner-only.</li>
 *   <li><b>What an impression means.</b> One viewer shown the post, as their client reported it, at most once per
 *       seen-marker retention window (seven days); the author's own views are excluded. Counting started when the
 *       writer shipped (V1044): posts older than that carry only the markers still inside the window at the time,
 *       so their totals under-read.</li>
 *   <li><b>Reactions by type.</b> The per-type counts live in {@code reactions_counter_shard}, which only
 *       {@code reactions} may read, and its api exposes no breakdown port. The author already gets the breakdown
 *       from {@code GET /reactions/POST/{postId}}; the total here is the post's denormalised counter.</li>
 *   <li><b>Saves.</b> {@code posts_bookmark} is "never surfaced to the post author", and {@code PostView} records
 *       why there is no count: an aggregate is how a private action is un-privated. Insights do not reopen that.</li>
 * </ul>
 *
 * <h2>Who may read them</h2>
 * The account that published the post, or — for a post published as a page — anybody holding a role on that page
 * ({@link com.nexora.pages.api.PageRole#canReadInsights}, the same rule {@code /pages/{id}/insights} applies).
 * Everybody else gets {@code 404 POST_NOT_FOUND}, identical to a post that does not exist: a {@code 403} would
 * confirm the id is a real post, which for a friends-only one is the disclosure the audience prevents.
 */
@Service
public class PostInsightsService {

    private final PostRepository posts;
    private final com.nexora.pages.api.PageAccess pages;
    private final Clock clock;

    public PostInsightsService(PostRepository posts, com.nexora.pages.api.PageAccess pages, Clock clock) {
        this.posts = posts;
        this.pages = pages;
        this.clock = clock;
    }

    /**
     * @throws NexoraException {@code POST_NOT_FOUND} when the post is absent, deleted, or not the viewer's
     */
    @Transactional(readOnly = true)
    public Insights insights(NexoraPrincipal viewer, UUID postId) {
        PostEntity post = posts.findLive(postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        if (!mayRead(viewer, post)) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }

        ShareBreakdownRow shares = posts.countSharesOf(postId);
        return new Insights(
                post.getId(),
                post.getReactionCount(),
                post.getCommentCount(),
                post.getShareCount(),
                shares == null ? 0 : shares.repostsOrZero(),
                shares == null ? 0 : shares.quotesOrZero(),
                post.getImpressionCount(),
                post.getUniqueViewerCount(),
                clock.instant());
    }

    /** Author, or a role holder on the page it was published as. Package-private for the test. */
    boolean mayRead(NexoraPrincipal viewer, PostEntity post) {
        if (viewer == null || viewer.isAnonymous()) {
            return false;
        }
        if (post.getAuthorId().equals(viewer.userId())) {
            return true;
        }
        UUID pageId = post.getAuthorPageId();
        if (pageId == null) {
            return false;
        }
        com.nexora.pages.api.PageRole role = pages.rolesOf(viewer.userId()).get(pageId);
        return role != null && role.canReadInsights();
    }

    /**
     * One post's numbers.
     *
     * @param reactions all reactions, any type — the post's denormalised counter. The per-type split is on
     *                  {@code GET /reactions/POST/{postId}}
     * @param comments  the post's comment counter
     * @param shares    reposts plus quotes, as the post's own counter records them (what {@code PostView.shareCount}
     *                  shows readers)
     * @param reposts   live plain reposts, counted now
     * @param quotes    live quotes, counted now. {@code reposts + quotes} is exact; {@code shares} is the maintained
     *                  counter, and where the two disagree the counted pair is the one to believe
     * @param impressions   times the post was reported shown to somebody other than its author, at most once per
     *                      viewer per seven-day window. Lags real time by the aggregation interval (about a minute)
     * @param uniqueViewers estimated distinct accounts among those impressions (±3% at large counts, near exact at
     *                      small ones). Never exceeds {@code impressions}. A number only: nothing identifies a viewer
     * @param asOf      when these were read. None of them is a snapshot of a window; each is the total since
     *                  publication
     */
    public record Insights(
            UUID postId,
            long reactions,
            long comments,
            long shares,
            long reposts,
            long quotes,
            long impressions,
            long uniqueViewers,
            Instant asOf
    ) {
    }
}
