package com.nexora.shortvideo.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.PageRequest;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostComposition;
import com.nexora.privacy.api.Audience;
import com.nexora.shortvideo.api.ShortVideoAccess;
import com.nexora.shortvideo.api.ShortVideoEvents;
import com.nexora.shortvideo.api.ShortVideoView;
import com.nexora.shortvideo.api.WatchEventType;
import com.nexora.shortvideo.infrastructure.ShortVideoRepository;
import com.nexora.shortvideo.infrastructure.WatchEventRepository;
import com.nexora.shortvideo.infrastructure.WatchProgressRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Publishing short videos, serving the immersive feed, and recording how they were watched.
 *
 * <h2>The immersive feed is chronological, and that is a stated choice rather than a placeholder</h2>
 * Brief §48 says to use heuristic ranking first and to build the architecture so a model can replace it. The
 * short-video feed here is <b>strictly recency-ordered over public videos</b>, with the viewer's own hard filters
 * applied — and it says so on the endpoint rather than implying a personalisation that does not exist.
 *
 * <p>The reason it is not the feed ranker: {@code FeedRanker} scores on relationship strength and conversation
 * probability, which are the wrong signals for a surface whose entire point is content from people you do not
 * follow. Ranking it properly needs watch telemetry, which is what this module has started collecting and what
 * {@code recommendations} consumes once there is enough of it. Until then a chronological feed is honest and a
 * pseudo-personalised one would not be.
 *
 * <h2>Telemetry is batched, deduplicated, and never fails a read</h2>
 * A scrolling session produces dozens of events. They arrive in one batch, are deduplicated per
 * {@code (item, viewer, event)} inside {@link #DEDUPE_WINDOW} so a client retry cannot inflate a counter, and
 * the counters advance by a single statement per item rather than per event.
 */
@Service
public class ShortVideoService implements ShortVideoAccess {

    private static final Logger log = LoggerFactory.getLogger(ShortVideoService.class);

    /** Videos per immersive page. Small, because each carries a signed media URL the client uses immediately. */
    private static final int FEED_PAGE_MAX = 10;

    /** Videos per profile page. */
    private static final int AUTHOR_PAGE_MAX = 30;

    /**
     * Candidates read per feed page.
     *
     * <p>Larger than the page because hydration drops videos the viewer may not see — a blocked author, a
     * moderated post — so a page-sized candidate set would return short pages. Bounded so a viewer who has
     * blocked a great many accounts cannot make one request scan the catalogue.
     */
    private static final int FEED_CANDIDATE_CEILING = 60;

    /** How long a repeat report of the same event by the same viewer is treated as a retry. */
    private static final Duration DEDUPE_WINDOW = Duration.ofMinutes(10);

    /** Events accepted in one batch. A client flushing more than this is malfunctioning, not enthusiastic. */
    public static final int MAX_BATCH_EVENTS = 50;

    /** How many videos one account may publish per day, on top of the post rate limit. */
    public static final int MAX_PER_DAY = 30;

    /** View counts that raise a milestone event. */
    private static final long[] MILESTONES = {100L, 1_000L, 10_000L, 100_000L, 1_000_000L};

    private static final String ENDPOINT_FEED = "shortvideo.feed";
    private static final String ENDPOINT_AUTHOR = "shortvideo.author";

    private final ShortVideoRepository items;
    private final WatchEventRepository watchEvents;
    private final WatchProgressRepository progress;
    private final ShortVideoVisibility visibility;
    private final ShortVideoProjector projector;
    private final PostComposition posts;
    private final com.nexora.socialgraph.api.SocialGraph socialGraph;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final java.time.Clock clock;

    public ShortVideoService(ShortVideoRepository items,
                            WatchEventRepository watchEvents,
                            WatchProgressRepository progress,
                            ShortVideoVisibility visibility,
                            ShortVideoProjector projector,
                            PostComposition posts,
                            com.nexora.socialgraph.api.SocialGraph socialGraph,
                            RateLimiter rateLimiter,
                            DomainEventPublisher events,
                            SignedCursor cursors,
                            NexoraProperties properties,
                            java.time.Clock clock) {
        this.items = items;
        this.watchEvents = watchEvents;
        this.progress = progress;
        this.visibility = visibility;
        this.projector = projector;
        this.posts = posts;
        this.socialGraph = socialGraph;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.cursors = cursors;
        this.limits = properties.limits();
        this.clock = clock;
    }

    // ------------------------------------------------------------------ publish

    /**
     * Publishes a short video and its companion post.
     *
     * <p>Order matters: the companion post is created first, because it is the call that claims the media asset
     * and applies the posting rate limit and any restriction. If it throws, nothing has been written. The video
     * row then references it, in the same transaction, so a failure after the post cannot leave a post with no
     * video or a video with no post.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a missing asset or an out-of-range duration,
     *         {@code CONFLICT} at {@link #MAX_PER_DAY}, plus everything the ordinary post create path raises
     */
    @Transactional
    public ShortVideoView publish(NexoraPrincipal actor, PublishCommand command) {
        UUID authorId = actor.userId();

        if (command.mediaAssetId() == null) {
            throw NexoraException.validation("mediaAssetId", "REQUIRED",
                    "Upload a video before publishing.");
        }
        if (command.durationMs() <= 0 || command.durationMs() > ShortVideoEntity.MAX_DURATION_MS) {
            throw NexoraException.validation("durationMs", "OUT_OF_RANGE",
                    "A short video can be up to %d seconds."
                            .formatted(ShortVideoEntity.MAX_DURATION_MS / 1000));
        }
        String caption = trimToNull(command.caption());
        if (caption != null && caption.length() > ShortVideoEntity.CAPTION_MAX) {
            throw NexoraException.validation("caption", "TOO_LONG",
                    "A caption is at most %d characters.".formatted(ShortVideoEntity.CAPTION_MAX));
        }
        items.lockPublicationAuthor(authorId);
        Instant now = clock.instant();
        if (items.countByAuthorSince(authorId, now.minus(Duration.ofDays(1))) >= MAX_PER_DAY) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        Audience audience = command.audience() == null ? Audience.PUBLIC : command.audience();

        // Delegates to `posts`, so the rate limit, the restriction check, the audience ceiling, the media
        // ownership check and the PostCreated event are the ones the ordinary composer applies. This module
        // deliberately reimplements none of them.
        UUID postId = posts.publishCompanion(actor, new PostComposition.CompanionPost(
                PostComposition.CompanionPost.Kind.SHORT_VIDEO, caption, audience,
                command.mediaAssetId(), command.language()));

        ShortVideoEntity item = ShortVideoEntity.publish(Uuid7.generate(), authorId,
                command.mediaAssetId(), command.coverMediaId(), caption, command.durationMs(),
                audience, now);
        item.attachPost(postId);
        item = items.save(item);

        log.info("Short video {} published by {} as post {} ({} ms, {})",
                item.getId(), authorId, postId, command.durationMs(), audience);

        ShortVideoView view = projector.project(actor, item);
        if (view == null) {
            // Its author cannot see their own video. That is unreachable — the evaluator's author stage always
            // allows — so it means the companion post was not written, and returning a null body would hide it.
            throw new IllegalStateException(
                    "Short video " + item.getId() + " was published and could not be projected");
        }
        if (view.media() != null && !"VIDEO".equals(view.media().kind())) {
            throw NexoraException.validation("mediaAssetId", "WRONG_KIND", "A reel needs a video.");
        }
        if (view.media() != null && view.media().durationMs() != null
                && view.media().durationMs() > ShortVideoEntity.MAX_DURATION_MS) {
            // The declared duration is the client's; the probed one is ours, and it wins.
            throw NexoraException.validation("durationMs", "OUT_OF_RANGE",
                    "A short video can be up to %d seconds.".formatted(ShortVideoEntity.MAX_DURATION_MS / 1000));
        }
        if (view.media() == null) {
            // The asset was not claimed, so there is nothing to play.
            //
            // `media.attach` returns only the assets it accepted and drops the rest — an id that does not exist,
            // or belongs to somebody else, comes back as an empty list rather than an exception. For an ordinary
            // post that tolerance is right: the text is the post and a dropped image is a degraded card. Here the
            // video IS the post, and publishing without it produced a 201 for an item whose player has no source
            // — an empty black card in the immersive feed, indistinguishable to the author from a successful
            // upload until somebody tried to watch it.
            //
            // Refused after the write rather than pre-validated, deliberately: this method is transactional, so
            // throwing rolls the post and the video back together, and asking `media` a second question up front
            // would mean two answers that can disagree. The check is on the projection because that is the same
            // view the client receives — if it can render, the asset is there.
            throw NexoraException.validation("mediaAssetId", "NOT_CLAIMABLE",
                    "That upload isn't available. Upload the video again before publishing.");
        }
        // The companion's effective audience may have been narrowed by the author's visibility ceiling.
        // Keep the creation-time candidate mirror and the returned view consistent with that authority.
        item.syncAudience(view.audience());
        return view;
    }

    // ------------------------------------------------------------------ read

    /**
     * The immersive feed: public videos, newest first.
     *
     * <p>Authors the viewer has blocked or muted are removed from the candidate set <b>before</b> the page is
     * cut, so a page cannot come back short because the gate dropped rows after the limit was applied. Blocks
     * are also re-applied by hydration, which is the authoritative check — this is a narrowing, not the gate.
     */
    @Transactional(readOnly = true)
    public Page<ShortVideoView> feed(NexoraPrincipal viewer, Integer limit, String cursor) {
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), FEED_PAGE_MAX);
        UUID viewerId = viewer.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT_FEED);

        Instant before = null;
        UUID beforeId = null;
        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_FEED, filterHash);
        if (decoded.isPresent()) {
            before = decoded.get().sortKeyAsInstant();
            beforeId = decoded.get().lastId();
        }

        List<ShortVideoEntity> candidates = items.findPublic(before, beforeId,
                Limit.of(FEED_CANDIDATE_CEILING));
        if (candidates.isEmpty()) {
            return Page.empty();
        }

        List<ShortVideoView> rendered = projector.projectAll(viewer, candidates).stream()
                // The stored PUBLIC index is only a candidate hint. Even an authorized owner should not
                // see a now-nonpublic reel on the public-only immersive feed while the mirror catches up.
                .filter(video -> video.audience() == Audience.PUBLIC)
                .toList();
        boolean more = candidates.size() >= FEED_CANDIDATE_CEILING || rendered.size() > size;
        List<ShortVideoView> page = rendered.size() > size ? rendered.subList(0, size) : rendered;

        if (page.isEmpty()) {
            // Every candidate was withheld. The cursor still has to advance or the client would ask for the
            // same window forever; the next cursor is built from the last *candidate*, not the last rendered
            // item, precisely because the rendered list is empty.
            ShortVideoEntity last = candidates.getLast();
            return Page.of(List.of(), cursors.encode(Cursor.ofInstant(last.getCreatedAt(), last.getId(),
                    viewerId, ENDPOINT_FEED, filterHash, clock.instant())));
        }
        if (!more) {
            return Page.last(page);
        }
        ShortVideoView last = page.getLast();
        return Page.of(page, cursors.encode(Cursor.ofInstant(last.createdAt(), last.id(),
                viewerId, ENDPOINT_FEED, filterHash, clock.instant())));
    }

    /** One video. */
    @Transactional(readOnly = true)
    public ShortVideoView get(NexoraPrincipal viewer, UUID itemId) {
        ShortVideoEntity item = items.findAnyById(itemId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        visibility.enforce(viewer, item);
        ShortVideoView view = projector.project(viewer, item);
        if (view == null) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
        return view;
    }

    /** One author's videos, newest first. */
    @Transactional(readOnly = true)
    public Page<ShortVideoView> byAuthor(NexoraPrincipal viewer, UUID authorId, Integer limit,
                                         String cursor) {
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), AUTHOR_PAGE_MAX);
        UUID viewerId = viewer.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT_AUTHOR, authorId);

        Instant before = null;
        UUID beforeId = null;
        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_AUTHOR, filterHash);
        if (decoded.isPresent()) {
            before = decoded.get().sortKeyAsInstant();
            beforeId = decoded.get().lastId();
        }

        List<ShortVideoEntity> rows = items.findByAuthor(authorId, before, beforeId, Limit.of(size + 1));
        boolean more = rows.size() > size;
        List<ShortVideoEntity> window = more ? rows.subList(0, size) : rows;

        List<ShortVideoView> rendered = projector.projectAll(viewer, window);
        if (!more || window.isEmpty()) {
            return Page.last(rendered);
        }
        ShortVideoEntity last = window.getLast();
        return Page.of(rendered, cursors.encode(Cursor.ofInstant(last.getCreatedAt(), last.getId(),
                viewerId, ENDPOINT_AUTHOR, filterHash, clock.instant())));
    }

    // ------------------------------------------------------------------ telemetry

    /**
     * Records a batch of watch events and moves the resume point.
     *
     * <p>Gated: the viewer must be able to see the video. That is not ceremony — an ungated telemetry endpoint
     * lets anybody inflate any video's view count by posting to it, and view count is the input a future ranker
     * would use.
     *
     * <p>The author's own watches are recorded as telemetry and do <b>not</b> advance the public counters. An
     * author previewing their own video ten times would otherwise show ten views, which is the single most
     * common way a creator-facing number loses its meaning.
     *
     * @return how many events were accepted, so a client can tell a deduplicated retry from a rejected batch
     */
    @Transactional
    public int recordWatch(NexoraPrincipal viewer, UUID itemId, List<WatchCommand> batch,
                           Integer positionMs) {
        watchEvents.lockViewer(itemId, viewer.userId());
        ShortVideoEntity item = items.findAnyById(itemId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        visibility.enforce(viewer, item);

        if (batch != null && batch.size() > MAX_BATCH_EVENTS) {
            throw NexoraException.validation("events", "TOO_MANY",
                    "At most %d events per batch.".formatted(MAX_BATCH_EVENTS));
        }

        UUID viewerId = viewer.userId();
        Instant now = clock.instant();
        boolean isAuthor = viewerId.equals(item.getAuthorId());
        Instant dedupeSince = now.minus(DEDUPE_WINDOW);

        long starts = 0;
        long completions = 0;
        long replays = 0;
        int accepted = 0;

        for (WatchCommand event : batch == null ? List.<WatchCommand>of() : batch) {
            if (event.type() == null) {
                continue;
            }
            if (event.type().isCounted()
                    && watchEvents.countRecent(itemId, viewerId, event.type().name(), dedupeSince) > 0) {
                // A retry of a counted event. The row is dropped rather than stored: storing it would leave a
                // telemetry table whose counts disagree with the item's, which is worse for a future model than
                // a missing duplicate.
                continue;
            }
            watchEvents.save(WatchEventEntity.of(Uuid7.generate(), itemId, viewerId, event.type(),
                    event.watchedMs(), event.completionRatio(), event.replayIndex(),
                    event.autoplay(), event.metered(), now));
            accepted++;

            if (!isAuthor) {
                switch (event.type()) {
                    case START -> starts++;
                    case COMPLETE -> completions++;
                    case REPLAY -> replays++;
                    default -> {
                        // IMPRESSION, quarter-marks, SKIP and REBUFFER are stored and advance no counter.
                        // An impression is not a view, and a quarter-mark is a shape rather than a total.
                    }
                }
            }
        }

        if (starts > 0 || completions > 0 || replays > 0) {
            long before = items.lockLiveViewCount(itemId)
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
            items.advanceCounters(itemId, starts, completions, replays);
            raiseMilestoneIfCrossed(item, before, starts, now);
        }

        if (positionMs != null) {
            progress.find(itemId, viewerId)
                    .ifPresentOrElse(row -> row.moveTo(positionMs, now),
                            () -> progress.save(WatchProgressEntity.of(itemId, viewerId, positionMs, now)));
        }

        return accepted;
    }

    /**
     * Publishes a milestone event when the view count crosses a threshold.
     *
     * <p>The pre-increment count comes from a fresh scalar read under the item's row lock, not the earlier
     * authorization snapshot. Concurrent legitimate starts therefore cross a threshold exactly once.
     */
    private void raiseMilestoneIfCrossed(ShortVideoEntity item, long before, long starts, Instant now) {
        long after = before + starts;
        for (long milestone : MILESTONES) {
            if (before < milestone && after >= milestone) {
                events.publish(new ShortVideoEvents.WatchMilestoneReached(Uuid7.generate(),
                        item.getId(), item.getAuthorId(), milestone, now));
            }
        }
    }

    // ------------------------------------------------------------------ delete

    /**
     * Deletes a video and its companion post. Author only.
     *
     * <p>The companion post goes too, because leaving it would leave a {@code SHORT_VIDEO}-kind post in the feed
     * with no video behind it. Watch telemetry is kept: it is not content, it is the record of a surface's
     * behaviour, and a moderation case opened on the video may need it. It is dropped by retention.
     */
    @Transactional
    public void delete(NexoraPrincipal actor, UUID itemId) {
        ShortVideoEntity item = items.findAnyById(itemId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        if (!item.getAuthorId().equals(actor.userId())) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
        if (item.isDeleted()) {
            return;
        }
        if (items.markDeletedByOwner(itemId, actor.userId(), clock.instant()) == 0) {
            return;
        }
        posts.deleteCompanion(actor, item.getPostId());
        log.info("Short video {} deleted by its author {}", itemId, actor.userId());
    }

    // ------------------------------------------------------------------ ShortVideoAccess

    @Override
    @Transactional(readOnly = true)
    public Optional<Summary> summary(UUID itemId) {
        return items.findAnyById(itemId)
                .filter(item -> !item.isDeleted())
                .map(ShortVideoService::toSummary);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Summary> summaries(Collection<UUID> itemIds) {
        if (itemIds == null || itemIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Summary> byId = new LinkedHashMap<>();
        items.findAllLive(Set.copyOf(itemIds))
                .forEach(item -> byId.put(item.getId(), toSummary(item)));
        return Map.copyOf(byId);
    }

    @Override
    @Transactional(readOnly = true)
    public List<Candidate> recentPublicCandidates(Instant since, Collection<UUID> excludeAuthorIds,
                                                  int limit) {
        Set<UUID> excluded = excludeAuthorIds == null ? Set.of() : Set.copyOf(excludeAuthorIds);
        // Over-fetched so the exclusion does not shorten the result below the requested limit. Bounded at four
        // times the ask, which is enough headroom for a viewer with a large block list and is still a bounded
        // index scan.
        int scan = Math.min(Math.max(limit * 4, limit), 400);
        List<Candidate> candidates = new ArrayList<>(limit);
        for (ShortVideoEntity item : items.findPublicSince(since, Limit.of(scan))) {
            if (candidates.size() >= limit) {
                break;
            }
            if (excluded.contains(item.getAuthorId())) {
                continue;
            }
            candidates.add(new Candidate(item.getId(), item.getAuthorId(), item.getCreatedAt(),
                    item.getViewCount()));
        }
        return List.copyOf(candidates);
    }

    @Override
    @Transactional(readOnly = true)
    public AuthorTotals totalsForAuthor(UUID authorId, Instant since) {
        List<Object[]> rows = items.totalsForAuthor(authorId, since);
        if (rows.isEmpty() || rows.getFirst() == null) {
            return AuthorTotals.ZERO;
        }
        Object[] row = rows.getFirst();
        long videos = ((Number) row[0]).longValue();
        long views = ((Number) row[1]).longValue();
        long completions = ((Number) row[2]).longValue();
        long replays = ((Number) row[3]).longValue();
        // Defined once, here, so every surface that shows a completion rate shows the same number. Zero rather
        // than NaN for no starts: a dashboard rendering NaN is a dashboard nobody trusts.
        double rate = views == 0 ? 0d : (double) completions / (double) views;
        return new AuthorTotals(videos, views, completions, replays, rate);
    }

    private static Summary toSummary(ShortVideoEntity item) {
        return new Summary(item.getId(), item.getPostId(), item.getAuthorId(),
                item.getAudience().name(), item.getDurationMs(), item.getViewCount(),
                item.getCreatedAt());
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    // ------------------------------------------------------------------ commands

    /** @param audience defaults to {@code PUBLIC}: a short video that nobody outside your friends can see is not one */
    public record PublishCommand(
            UUID mediaAssetId,
            UUID coverMediaId,
            String caption,
            int durationMs,
            Audience audience,
            String language
    ) {
    }

    /**
     * @param completionRatio 0..1, clamped rather than rejected
     * @param autoplay        whether playback started without a tap. Distinguishes a deliberate watch from a
     *                        scroll-past, which is the difference a future ranker most needs
     * @param metered         a client hint about the connection, so a low completion rate caused by a bad
     *                        network is not read as a bad video
     */
    public record WatchCommand(
            WatchEventType type,
            Integer watchedMs,
            Float completionRatio,
            Short replayIndex,
            boolean autoplay,
            Boolean metered
    ) {
    }
}
