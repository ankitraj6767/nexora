package com.nexora.feed.domain;

import com.nexora.feed.api.FeedKind;
import com.nexora.feed.infrastructure.NegativeSignalRepository;
import com.nexora.feed.infrastructure.PullAuthorRepository;
import com.nexora.feed.infrastructure.SeenMarkerRepository;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.api.PostView;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Reads the feeds.
 *
 * <h2>Three feeds, not one feed with a switch</h2>
 * {@code FOLLOWING} and {@code FRIENDS} are strictly reverse-chronological and are never reordered. That is the
 * product promise: a user who does not want a ranked feed must have somewhere to go that is genuinely not
 * ranked. A "chronological" toggle that still reorders is the single most-complained-about behaviour in this
 * category of product, and it is worth giving up the flexibility to avoid it.
 *
 * <h2>How a HOME page is built</h2>
 * <ol>
 *   <li>Read materialised timeline entries — the posts fanned out at write time.</li>
 *   <li>Add a bounded pull over large authors from {@code feed_pull_author}, the other half of the hybrid.</li>
 *   <li>Drop candidates the viewer has hidden. Hard filter, before ranking, so a hidden post cannot be
 *       promoted back by a high score.</li>
 *   <li>Score the survivors with {@link FeedRanker}.</li>
 *   <li>Hydrate through {@code PostAccess}, which re-applies the full privacy gate in batch.</li>
 * </ol>
 *
 * <p>Step 5 is why steps 1–4 may be approximate. A timeline row is a <em>candidate</em>; nothing is authorized
 * by being in the table. A row for a post the viewer may no longer see produces a page one item shorter, never
 * a leak — and that separation is what allows the fan-out to be fast and dumb.
 *
 * <h2>Over-fetch, and why the page can be short</h2>
 * Candidates are fetched at a multiple of the requested size because the gate will drop some. Even so a page
 * can come back shorter than asked. Clients must page on the cursor and not treat a short page as the end,
 * which is documented on the response.
 */
@Service
public class FeedService {

    private static final Logger log = LoggerFactory.getLogger(FeedService.class);

    /**
     * How many candidates to fetch per requested item.
     *
     * <p>Three is a compromise. Too low and a viewer who follows mostly restricted accounts gets near-empty
     * pages; too high and every feed request pays to load and score posts it throws away.
     */
    private static final int OVERFETCH_FACTOR = 3;

    /** Window over which a {@code NOT_INTERESTED} tap still shades ranking. */
    private static final Duration NEGATIVE_SIGNAL_WINDOW = Duration.ofDays(90);

    /**
     * How many post ids one impression report may carry.
     *
     * <p>A page is at most {@code pageSizeMax} (100) and a client may batch a few pages before reporting, so
     * this is generous. It is a bound rather than a validation of intent: without it, one request could insert
     * a million rows into a table nobody reads back, which is a cheap way to fill a disk.
     */
    private static final int MAX_IMPRESSIONS_PER_REPORT = 200;

    private final TimelineEntryRepository timeline;
    private final PullAuthorRepository pullAuthors;
    private final NegativeSignalRepository negativeSignals;
    private final SeenMarkerRepository seenMarkers;
    private final PostAccess posts;
    private final PostFeedHydration hydration;
    private final SocialGraph socialGraph;
    private final PrivacyDecisionService privacy;
    private final ContentSafety contentSafety;
    private final FeedRanker ranker;
    private final RateLimiter rateLimiter;
    private final NexoraProperties.Feed config;
    private final NexoraProperties.Limits limits;
    private final Clock clock;

    public FeedService(TimelineEntryRepository timeline,
                       PullAuthorRepository pullAuthors,
                       NegativeSignalRepository negativeSignals,
                       SeenMarkerRepository seenMarkers,
                       PostAccess posts,
                       PostFeedHydration hydration,
                       SocialGraph socialGraph,
                       PrivacyDecisionService privacy,
                       ContentSafety contentSafety,
                       FeedRanker ranker,
                       RateLimiter rateLimiter,
                       NexoraProperties properties,
                       Clock clock) {
        this.timeline = timeline;
        this.pullAuthors = pullAuthors;
        this.negativeSignals = negativeSignals;
        this.seenMarkers = seenMarkers;
        this.posts = posts;
        this.hydration = hydration;
        this.socialGraph = socialGraph;
        this.privacy = privacy;
        this.contentSafety = contentSafety;
        this.ranker = ranker;
        this.rateLimiter = rateLimiter;
        this.config = properties.feed();
        this.limits = properties.limits();
        this.clock = clock;
    }

    /**
     * Reads a page of a feed.
     *
     * @param before cursor: return posts created strictly before this instant. Null for the first page
     * @return the page, plus the cursor for the next one
     */
    @Transactional(readOnly = true)
    public Page read(NexoraPrincipal viewer, FeedKind kind, Instant before, int limit) {
        UUID viewerId = viewer.userId();
        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());

        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS,
                RateLimiter.userKey(viewerId));

        return switch (kind) {
            case HOME -> home(viewer, before, capped);
            case FOLLOWING -> chronological(viewer, before, capped, FeedKind.FOLLOWING);
            case FRIENDS -> chronological(viewer, before, capped, FeedKind.FRIENDS);
        };
    }

    // ------------------------------------------------------------------ HOME

    private Page home(NexoraPrincipal viewer, Instant before, int limit) {
        UUID viewerId = viewer.userId();
        int candidateLimit = limit * OVERFETCH_FACTOR;

        Set<UUID> hiddenPosts = new HashSet<>(negativeSignals.hiddenPostIds(viewerId));
        Set<UUID> hiddenAuthors = new HashSet<>(negativeSignals.hiddenAuthorIds(viewerId));

        // Materialised half.
        List<TimelineEntryEntity> entries =
                timeline.findChronological(viewerId, before, Limit.of(candidateLimit));

        Map<UUID, Cand> candidates = new LinkedHashMap<>();
        for (TimelineEntryEntity entry : entries) {
            if (hiddenPosts.contains(entry.getPostId()) || hiddenAuthors.contains(entry.getAuthorId())) {
                continue;
            }
            candidates.putIfAbsent(entry.getPostId(), Cand.of(entry));
        }

        // Pull half: large authors, fetched at read time.
        List<UUID> pullList = pullAuthors.findAuthorIds(viewerId);
        if (!pullList.isEmpty()) {
            List<UUID> bounded = pullList.size() > config.pullAuthorLimit()
                    ? pullList.subList(0, config.pullAuthorLimit())
                    : pullList;
            for (TimelineEntryEntity entry :
                    timeline.findByAuthors(viewerId, bounded, before, Limit.of(candidateLimit))) {
                if (hiddenPosts.contains(entry.getPostId())
                        || hiddenAuthors.contains(entry.getAuthorId())) {
                    continue;
                }
                candidates.putIfAbsent(entry.getPostId(), Cand.of(entry));
            }
        }

        if (candidates.isEmpty()) {
            return Page.empty(FeedKind.HOME);
        }

        List<UUID> ranked = rank(viewer, candidates.values());
        List<PostView> hydrated = hydration.hydrate(viewer, ranked.subList(0, Math.min(ranked.size(), limit)));

        return page(FeedKind.HOME, hydrated, candidates);
    }

    /**
     * Scores and orders candidates.
     *
     * <p>Relationships and negative-signal counts are loaded once for the whole candidate set, not per
     * candidate. Per-candidate loading is the N+1 that makes a feed page slow in a way that only shows up with
     * real follow graphs, and {@code QueryCountAssertion} is meant to fail the build over it.
     */
    private List<UUID> rank(NexoraPrincipal viewer, java.util.Collection<Cand> candidates) {
        UUID viewerId = viewer.userId();

        Set<UUID> authorIds = new LinkedHashSet<>();
        for (Cand candidate : candidates) {
            authorIds.add(candidate.authorId());
        }

        Map<UUID, Relationship> relationships = socialGraph.relationships(viewerId, authorIds);

        Map<UUID, Integer> notInterested = new HashMap<>();
        for (Object[] row : negativeSignals.notInterestedCounts(
                viewerId, authorIds, clock.instant().minus(NEGATIVE_SIGNAL_WINDOW))) {
            notInterested.put((UUID) row[0], ((Number) row[1]).intValue());
        }

        /*
         * Which of these candidates the viewer has already been shown. One query for the whole candidate set,
         * scoped to the candidate ids rather than reading the viewer's impression history — the history is
         * unbounded and this is sixty ids against a primary key.
         *
         * Batched here for the same reason the relationships are: a per-candidate lookup is the N+1 that only
         * shows up once a real account has scrolled a few thousand posts.
         */
        Set<UUID> postIds = new LinkedHashSet<>();
        for (Cand candidate : candidates) {
            postIds.add(candidate.postId());
        }
        Set<UUID> seen = postIds.isEmpty()
                ? Set.of()
                : new HashSet<>(seenMarkers.seenAmong(viewerId, postIds));

        /*
         * Moderation labels for the candidate set. One query, batched like the three above, and the reason it is
         * here rather than reused from hydration is ordering: hydration runs after ranking, so by the time
         * PostService.project loads labels the page order is already decided. A label that only affects rendering
         * is not a reach penalty, which is what CONTENT_LABEL_SENSITIVE is supposed to be.
         *
         * Not viewer-scoped, deliberately. PostVisibility.labelsFor has an overload that folds the geo rule
         * against the viewer's country; this uses the plain form because the ranker is only permitted to see the
         * two labels that leave content visible (FeedRanker.Safety). Geo-withholding and removal are the privacy
         * gate's decisions and it makes them during hydration — a ranker that also acted on them would be a
         * second, weaker place deciding what a viewer may see.
         */
        Map<UUID, ContentSafety.Label> labels = postIds.isEmpty()
                ? Map.of()
                : contentSafety.labelsFor(ContentSafety.ContentType.POST, postIds);

        Instant now = clock.instant();
        Map<UUID, Integer> perAuthorInPage = new HashMap<>();

        record Scored(UUID postId, double score, Instant createdAt) {
        }
        List<Scored> scored = new ArrayList<>(candidates.size());

        for (Cand candidate : candidates) {
            int alreadyFromAuthor = perAuthorInPage.getOrDefault(candidate.authorId(), 0);

            /*
             * Engagement comes off the timeline row, cached there by FeedEngagementHandler. Both counts were
             * literal zeros until that handler existed, which silenced the engagement term (weight 0.8) and
             * pinned contentQuality to its no-engagement branch — two of nine terms, not one.
             *
             * They are read from the row rather than fetched because fetching is a query per candidate or a
             * join into `posts`, and this loop runs on the hottest read path in the product. The cost of the
             * cache is that a count can be a few seconds stale, which nudges an ordering; the counts a client
             * renders come from hydration, which reads the post row.
             */
            FeedRanker.Candidate input = new FeedRanker.Candidate(
                    candidate.postId(),
                    candidate.authorId(),
                    candidate.createdAt(),
                    relationships.get(candidate.authorId()),
                    candidate.reactionCount(),
                    candidate.commentCount(),
                    notInterested.getOrDefault(candidate.authorId(), 0),
                    seen.contains(candidate.postId()),
                    alreadyFromAuthor,
                    safetyOf(labels.get(candidate.postId())));

            scored.add(new Scored(candidate.postId(), ranker.score(input, now), candidate.createdAt()));
            perAuthorInPage.merge(candidate.authorId(), 1, Integer::sum);
        }

        scored.sort((a, b) -> {
            int byScore = Double.compare(b.score(), a.score());
            // Deterministic tie-break, newest first. Without it two equal scores can swap between requests and
            // the same post appears on two consecutive pages while another is skipped entirely.
            return byScore != 0 ? byScore : b.createdAt().compareTo(a.createdAt());
        });

        return scored.stream().map(Scored::postId).toList();
    }

    /**
     * Narrows a moderation label to the two flags ranking may act on.
     *
     * <p>An absent label is the common case — {@code labelsFor} omits unlabelled items rather than mapping them
     * to an empty record — and becomes {@link FeedRanker.Safety#NONE}.
     *
     * <p>{@code hidesContent} and {@code blockedRegions} are dropped here rather than in the ranker, so the
     * ranker never receives them at all. Both are the privacy gate's business and it applies them during
     * hydration; a demotion is not a substitute for withholding, and treating it as one would be a weaker control
     * in the place a reader actually sees the content.
     */
    private static FeedRanker.Safety safetyOf(ContentSafety.Label label) {
        if (label == null) {
            return FeedRanker.Safety.NONE;
        }
        return new FeedRanker.Safety(label.interstitial(), label.requiresAdult());
    }

    // ------------------------------------------------------------------ FOLLOWING / FRIENDS

    /**
     * Reverse-chronological, restricted to a relationship.
     *
     * <p>Not ranked, ever. The author set is resolved from the graph and used to filter the viewer's own
     * materialised timeline, so this shares the fan-out rather than re-querying posts.
     */
    private Page chronological(NexoraPrincipal viewer, Instant before, int limit, FeedKind kind) {
        UUID viewerId = viewer.userId();

        List<UUID> authorIds = kind == FeedKind.FRIENDS
                ? socialGraph.friendIds(viewerId, config.pullAuthorLimit())
                : socialGraph.activeFolloweeIdsByReach(viewerId, config.pullAuthorLimit());

        if (authorIds.isEmpty()) {
            return Page.empty(kind);
        }

        Set<UUID> hiddenPosts = new HashSet<>(negativeSignals.hiddenPostIds(viewerId));
        Set<UUID> hiddenAuthors = new HashSet<>(negativeSignals.hiddenAuthorIds(viewerId));

        List<TimelineEntryEntity> entries = timeline.findByAuthors(
                viewerId, authorIds, before, Limit.of(limit * OVERFETCH_FACTOR));

        Map<UUID, Cand> ordered = new LinkedHashMap<>();
        for (TimelineEntryEntity entry : entries) {
            if (hiddenPosts.contains(entry.getPostId()) || hiddenAuthors.contains(entry.getAuthorId())) {
                continue;
            }
            ordered.putIfAbsent(entry.getPostId(), Cand.of(entry));
        }

        List<UUID> ids = ordered.keySet().stream().limit(limit).toList();
        return page(kind, hydration.hydrate(viewer, ids), ordered);
    }

    // ------------------------------------------------------------------ impressions

    /**
     * Records which posts were actually shown to the viewer.
     *
     * <p>Feeds the ranker's repetition penalty: a post the viewer has already been given a chance to read is
     * pushed down, never removed. {@code feed_seen_marker} had existed since {@code V1006} with no writer and
     * no reader, so that penalty had never once applied.
     *
     * <h2>The post ids are not resolved through the privacy gate, deliberately</h2>
     * Every other write on this service resolves a post id first, so that a signal cannot be recorded against
     * something the caller cannot see and the endpoint cannot become an existence oracle. This one does not,
     * and the difference is that a marker discloses nothing and grants nothing. It is a note that <em>this
     * viewer</em> saw <em>this id</em>, readable only by the ranker, only for that viewer, and its only effect
     * is to lower one of their own candidates. Reporting an id they were never shown demotes a post for
     * themselves — a strange thing to do and not an attack. Gating would mean up to two hundred gate
     * evaluations on a fire-and-forget write, to protect nothing.
     *
     * <p>What is bounded instead is volume, because that is the real abuse: the batch size is capped, so one
     * request cannot insert an unbounded number of rows.
     *
     * <h2>Nothing about attention is stored</h2>
     * The API contract mentions positions and dwell times. Neither is recorded, and that is a decision rather
     * than an omission: dwell time is the input to optimising for time spent, which is the thing this product
     * explicitly does not optimise for, and storing it "for later" is how it ends up in a model. A marker says
     * only that a post was on screen.
     *
     * @return how many markers were new; the rest were already recorded
     */
    @Transactional
    public int recordImpressions(NexoraPrincipal actor, List<UUID> postIds) {
        UUID viewerId = actor.userId();

        if (postIds == null || postIds.isEmpty()) {
            // Not an error. A client batching impressions will occasionally flush an empty batch, and failing
            // that would turn a no-op into an error the client has to special-case.
            return 0;
        }
        if (postIds.size() > MAX_IMPRESSIONS_PER_REPORT) {
            throw NexoraException.validation("postIds", "TOO_MANY",
                    "Report at most %d posts at a time.".formatted(MAX_IMPRESSIONS_PER_REPORT));
        }

        // Deduplicated before the insert. A client reporting the same post twice in one batch would otherwise
        // make `unnest` produce two rows for one key, and ON CONFLICT DO NOTHING resolves that per row —
        // correct, but it turns a client bug into wasted work on the write path.
        UUID[] unique = postIds.stream()
                .filter(java.util.Objects::nonNull)
                .distinct()
                .toArray(UUID[]::new);
        if (unique.length == 0) {
            return 0;
        }

        int recorded = seenMarkers.record(viewerId, unique, clock.instant());
        log.debug("{} reported {} impression(s), {} new", viewerId, unique.length, recorded);
        return recorded;
    }

    // ------------------------------------------------------------------ negative signals

    /**
     * Records "not interested", "hide this post" or "hide this author".
     *
     * <p>These have visible effect — {@code HIDE_POST} and {@code HIDE_AUTHOR} are hard filters applied before
     * ranking, and {@code NOT_INTERESTED} feeds the repetition penalty. A control that recorded a row and
     * changed nothing would be the worst kind of fake button: the user believes they have taught the system
     * something.
     */
    @Transactional
    public void recordNegativeSignal(NexoraPrincipal actor, NegativeSignalEntity.Signal signal,
                                     UUID postId, UUID authorId, FeedKind feedKind) {
        UUID viewerId = actor.userId();

        if (signal == NegativeSignalEntity.Signal.HIDE_TOPIC) {
            // No topic classifier exists, so this cannot be honoured. Accepting it silently would be a
            // control that does nothing.
            throw NexoraException.notImplemented("Hiding a topic needs the topic classifier.");
        }

        UUID resolvedAuthor = authorId;
        if (postId != null) {
            // Resolving through the gate means a signal cannot be recorded against a post the caller cannot
            // see, which would otherwise make this endpoint an existence oracle.
            var facts = posts.resolveForActor(actor, postId)
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
            resolvedAuthor = facts.authorId();
        }

        if (signal == NegativeSignalEntity.Signal.HIDE_AUTHOR && resolvedAuthor == null) {
            throw NexoraException.validation("authorId", "REQUIRED",
                    "Hiding an author needs the author or a post by them.");
        }
        if (resolvedAuthor != null && resolvedAuthor.equals(viewerId)) {
            throw NexoraException.validation("authorId", "SELF",
                    "You can't hide your own posts from your feed.");
        }

        // Idempotent: tapping twice is the same intent, and a duplicate row would double the penalty for one
        // decision.
        boolean already = switch (signal) {
            case HIDE_POST -> postId != null
                    && negativeSignals.existsByUserIdAndSignalAndPostId(viewerId, signal, postId);
            case HIDE_AUTHOR -> negativeSignals
                    .existsByUserIdAndSignalAndAuthorId(viewerId, signal, resolvedAuthor);
            default -> false;
        };
        if (already) {
            return;
        }

        negativeSignals.save(new NegativeSignalEntity(
                Uuid7.generate(), viewerId, signal, postId, resolvedAuthor, null,
                feedKind == null ? null : feedKind.name(), clock.instant()));

        // Hiding an author is acted on immediately rather than only at the next read, so the feed visibly
        // responds to the tap.
        if (signal == NegativeSignalEntity.Signal.HIDE_AUTHOR) {
            int removed = timeline.deleteByViewerAndAuthor(viewerId, resolvedAuthor);
            log.info("{} hid author {}; removed {} timeline entr(ies)", viewerId, resolvedAuthor, removed);
        } else {
            log.debug("{} recorded {} on post {}", viewerId, signal, postId);
        }
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Assembles a page.
     *
     * <p>{@code rankingVersion} is {@code 0} for {@code FOLLOWING} and {@code FRIENDS}, not the current weight
     * set. Those feeds are ordered by time and no weight touched them, so reporting a version would invite an
     * analyst to attribute a chronological-feed metric shift to a ranking change — a false trail, and the kind
     * that costs days because the number looked authoritative.
     */
    private Page page(FeedKind kind, List<PostView> items, Map<UUID, Cand> candidates) {
        Instant next = items.isEmpty() ? null : items.get(items.size() - 1).createdAt();

        long followedShare = items.stream()
                .filter(item -> {
                    Cand candidate = candidates.get(item.id());
                    return candidate != null
                            && (candidate.source() == TimelineEntryEntity.Source.FOLLOW
                            || candidate.source() == TimelineEntryEntity.Source.FRIEND);
                })
                .count();

        int percent = items.isEmpty() ? 100 : (int) ((followedShare * 100) / items.size());

        // Measured, not asserted. The floor in PRD.md is only real if a page that violates it produces a
        // signal an operator can see; today every entry is FOLLOW-sourced, and this is the check that will
        // catch it when recommendations start being injected.
        if (percent < config.minFollowedSharePercent() && !items.isEmpty()) {
            log.warn("Feed composition floor breached for {}: {}% followed, floor is {}%",
                    kind, percent, config.minFollowedSharePercent());
        }

        int version = kind == FeedKind.HOME ? ranker.weightsVersion() : 0;
        return new Page(kind, items, next, percent, version);
    }

    /**
     * Internal candidate, before scoring.
     *
     * @param reactionCount cached on the timeline row by {@link FeedEngagementHandler}, so ranking needs no
     *                      second query and no join into {@code posts}
     * @param commentCount  as above
     */
    private record Cand(UUID postId, UUID authorId, Instant createdAt,
                        TimelineEntryEntity.Source source,
                        int reactionCount, int commentCount) {

        static Cand of(TimelineEntryEntity entry) {
            return new Cand(entry.getPostId(), entry.getAuthorId(), entry.getPostCreatedAt(),
                    entry.getSource(), entry.getReactionCount(), entry.getCommentCount());
        }
    }

    /**
     * One page of a feed.
     *
     * @param items              hydrated posts, already privacy-gated. <b>May be shorter than requested</b>
     * @param nextCursor         pass as {@code before} for the next page; null when the feed is exhausted
     * @param followedSharePercent share of this page from followed or friend accounts, for the composition floor
     * @param rankingVersion     which weight set produced the order, so a metric change is attributable
     */
    public record Page(
            FeedKind kind,
            List<PostView> items,
            Instant nextCursor,
            int followedSharePercent,
            int rankingVersion
    ) {
        static Page empty(FeedKind kind) {
            return new Page(kind, List.of(), null, 100, 0);
        }
    }
}
