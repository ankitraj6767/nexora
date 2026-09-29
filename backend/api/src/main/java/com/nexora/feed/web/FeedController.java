package com.nexora.feed.web;

import com.nexora.feed.api.FeedKind;
import com.nexora.feed.domain.FeedService;
import com.nexora.feed.domain.NegativeSignalEntity;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.api.PostView;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The feeds.
 *
 * <h2>Authenticated only, with no anonymous variant</h2>
 * A feed is a personalised object; there is no meaningful anonymous version of "your home feed", and offering
 * one would either be a lie or a second ranked surface with different privacy properties. Signed-out discovery
 * is {@code GET /api/v1/posts/public}, which selects only {@code PUBLIC} rows in the query as well as at the
 * gate.
 *
 * <h2>Cursor pagination, never offsets</h2>
 * {@code before} is a timestamp cursor. Offsets are wrong for a feed on their own terms: new posts arrive
 * between requests, so page 2 by offset re-shows items from page 1 and skips others. The cursor is stable
 * against insertions.
 *
 * <p><b>A page may be shorter than {@code limit}.</b> Candidates are re-checked against the privacy gate during
 * hydration, so some are dropped. Clients must follow {@code nextCursor} and must not treat a short page as the
 * end of the feed — {@code nextCursor: null} is the only end-of-feed signal.
 */
@RestController
@RequestMapping("/api/v1/feed")
public class FeedController {

    private final FeedService feed;

    public FeedController(FeedService feed) {
        this.feed = feed;
    }

    /**
     * Ranked home feed.
     *
     * <p>Hybrid: materialised entries for ordinary authors merged with a bounded read-time pull for accounts
     * above the fan-out threshold.
     */
    @GetMapping
    @RequiresPermission(Permission.FEED_READ_OWN)
    public FeedResponse home(@RequestParam(name = "before", required = false) Instant before,
                             @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return FeedResponse.of(feed.read(CurrentPrincipal.require(), FeedKind.HOME, before, limit));
    }

    /**
     * Reverse-chronological, followed accounts only.
     *
     * <p>Never ranked. A user who does not want a ranked feed needs somewhere that is genuinely not ranked, and
     * a "chronological" toggle that quietly reorders is the most-complained-about behaviour in this product
     * category.
     */
    @GetMapping("/following")
    @RequiresPermission(Permission.FEED_READ_OWN)
    public FeedResponse following(@RequestParam(name = "before", required = false) Instant before,
                                  @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return FeedResponse.of(
                feed.read(CurrentPrincipal.require(), FeedKind.FOLLOWING, before, limit));
    }

    /** Reverse-chronological, accepted friends only. Also never ranked. */
    @GetMapping("/friends")
    @RequiresPermission(Permission.FEED_READ_OWN)
    public FeedResponse friends(@RequestParam(name = "before", required = false) Instant before,
                                @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return FeedResponse.of(feed.read(CurrentPrincipal.require(), FeedKind.FRIENDS, before, limit));
    }

    /**
     * Posts from communities the viewer is an active member of, newest first. Never ranked.
     *
     * <p>Memberships are resolved on every request, so leaving a community removes its posts from this feed
     * immediately; every post is still gated for the viewer (each community's container rule, each author's
     * audience and blocks). {@code followedSharePercent} is {@code 0} — this feed is made of rooms, not follows.
     */
    @GetMapping("/communities")
    @RequiresPermission(Permission.FEED_READ_OWN)
    public FeedResponse communities(@RequestParam(name = "before", required = false) Instant before,
                                    @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return FeedResponse.of(feed.read(CurrentPrincipal.require(), FeedKind.COMMUNITIES, before, limit));
    }

    /**
     * Recommended public posts from accounts the viewer does not follow.
     *
     * <p>Served by recommendations' POSTS pipeline ({@code rankingVersion} 3): friends-of-follows, followed and
     * engaged hashtags, the viewer's communities and globally engaging posts, heuristically ranked (see
     * {@code GET /recommendations/posts}). If that pipeline fails, the page is the public velocity window
     * ({@code rankingVersion} 2) instead. Either way it excludes the viewer's own posts, followed and befriended
     * authors, blocked (either way) and muted authors (the pipeline also restricted ones), hidden posts and authors,
     * authors the viewer
     * marked "not interested" in the last 90 days, reach-limited posts, and labelled posts beyond what the viewer's
     * settings admit. Pages are successive time windows: pass {@code nextCursor} as {@code before}.
     * {@code followedSharePercent} is always {@code 0} and {@code rankingVersion} identifies the discover formula,
     * not the home feed's weights.
     */
    @GetMapping("/discover")
    @RequiresPermission(Permission.FEED_READ_OWN)
    public FeedResponse discover(@RequestParam(name = "before", required = false) Instant before,
                                 @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return FeedResponse.of(feed.read(CurrentPrincipal.require(), FeedKind.DISCOVER, before, limit));
    }

    /**
     * Records that the viewer did not want something.
     *
     * <p>Has real effect: {@code HIDE_POST} and {@code HIDE_AUTHOR} are hard filters applied before ranking,
     * and {@code NOT_INTERESTED} feeds the repetition penalty. {@code HIDE_TOPIC} returns {@code 501} because
     * there is no topic classifier — accepting it and doing nothing would be a control that lies about having
     * taught the system something.
     */
    /**
     * Reports which posts were shown.
     *
     * <p>Feeds the repetition penalty, so a post the viewer has already scrolled past does not lead the next
     * page. Fire and forget: {@code 204}, and a client must not block rendering on it.
     *
     * <p>Its own permission rather than reusing the signal one, because the two say opposite things about
     * consent — a signal is something the person told the product, an impression is something the product
     * observed. See {@link Permission#FEED_IMPRESSION_WRITE_OWN}.
     *
     * <p>Positions and dwell times are deliberately not accepted. Dwell time is the input to optimising for
     * time spent, which this product does not optimise for; accepting it "for later" is how it reaches a model.
     */
    @PostMapping("/impressions")
    @RequiresPermission(Permission.FEED_IMPRESSION_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void impressions(@RequestBody(required = false) ImpressionRequest body) {
        feed.recordImpressions(CurrentPrincipal.require(),
                body == null ? List.of() : body.postIds());
    }

    @PostMapping("/signals/{signal}")
    @RequiresPermission(Permission.FEED_SIGNAL_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void signal(@PathVariable NegativeSignalEntity.Signal signal,
                       @RequestBody(required = false) SignalRequest body) {
        feed.recordNegativeSignal(
                CurrentPrincipal.require(),
                signal,
                body == null ? null : body.postId(),
                body == null ? null : body.authorId(),
                body == null ? null : body.feedKind());
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param postId   the post the signal is about; resolved through the privacy gate, so a post the caller
     *                 cannot see is a 404 rather than a recorded signal
     * @param authorId required only for {@code HIDE_AUTHOR} without a post
     * @param feedKind where the signal came from, for later attribution
     */
    public record SignalRequest(UUID postId, UUID authorId, FeedKind feedKind) {
    }

    /**
     * @param postIds the posts that were rendered into the viewport. At most 200 per report; a larger batch is
     *                a {@code 400} rather than a silent truncation, because a client that is over the limit
     *                needs to know its reports are incomplete
     */
    public record ImpressionRequest(List<UUID> postIds) {
    }

    /**
     * @param items                hydrated posts, privacy-gated. May be shorter than the requested limit
     * @param nextCursor           pass as {@code before} for the next page. Null means end of feed — this,
     *                             not a short page, is the end signal
     * @param followedSharePercent share of this page from followed or friend accounts
     * @param rankingVersion       the weight set that produced the order; {@code 0} for unranked feeds
     */
    public record FeedResponse(
            String kind,
            List<PostView> items,
            Instant nextCursor,
            int followedSharePercent,
            int rankingVersion
    ) {
        static FeedResponse of(FeedService.Page page) {
            return new FeedResponse(page.kind().name(), page.items(), page.nextCursor(),
                    page.followedSharePercent(), page.rankingVersion());
        }
    }
}
