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
    static final Duration NEGATIVE_SIGNAL_WINDOW = Duration.ofDays(90);

    /**
     * How many post ids one impression report may carry.
     *
     * <p>A page is at most {@code pageSizeMax} (100) and a client may batch a few pages before reporting, so
     * this is generous. It is a bound rather than a validation of intent: without it, one request could insert
     * a million rows into a table nobody reads back, which is a cheap way to fill a disk.
     */
    private static final int MAX_IMPRESSIONS_PER_REPORT = 200;

    /** Communities read per request for the communities feed. Far above what one person is active in. */
    private static final int MEMBERSHIP_LIMIT = 500;

    /** Followed tags read per page for the interest term. Matches the follow cap. */
    private static final int FOLLOWED_TAG_LIMIT = 1_000;

    /**
     * How far back discover looks on its first page. Three days: velocity is about what is moving now, and a
     * window this size still fills a page on a quiet deployment.
     */
    static final Duration DISCOVER_LOOKBACK = Duration.ofDays(3);

    /** Discover's candidate window per requested item — larger than the home feed's, because it excludes more. */
    private static final int DISCOVER_OVERFETCH = 5;

    /** Most posts one author may occupy on a discover page. */
    private static final int DISCOVER_PER_AUTHOR = 2;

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
    /** Candidate reads for the two feeds that are not built from materialised timelines. */
    private final com.nexora.posts.api.PostCandidates postCandidates;
    /** The viewer's followed hashtags — the explicit half of the interest term. */
    private final com.nexora.posts.api.HashtagFollows hashtagFollows;
    /** The hashtags the viewer's chosen interests cover — the implied half. */
    private final com.nexora.profiles.api.InterestProfile interests;
    /** Active reach limits: demoted in HOME, excluded from DISCOVER. */
    private final com.nexora.moderation.api.ReachLimits reachLimits;
    /** The viewer's community memberships, for COMMUNITIES. */
    private final com.nexora.communities.api.CommunityAccess communities;
    /** Authors' computed account risk, for the spam term. */
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.platform.security.RiskScores>
            riskScores;
    /** Which weight set ranks a viewer's home feed — the personalised-ranking experiment's bucketing. */
    private final RankingVariantSelector variants;
    /** Per-variant served pages, impressions and negative signals, for the experiment's guardrail. */
    private final FeedExperimentRecorder experiment;
    /** Smoothed reply-outcome rates per relationship × source bucket, for the conversation term. */
    private final FeedConversationModel conversations;
    /** The viewer's keyword mutes, applied to HOME, FOLLOWING and FRIENDS (posts owns the matching). */
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.posts.api.MutedKeywordFilter>
            mutedKeywords;
    /**
     * The viewer's content languages (V1073), for Discover's soft language preference. Null only for a unit test
     * built with the constructor that predates it, which then ranks exactly as version 1 did.
     */
    private final com.nexora.identity.api.ContentLanguagePreferences readingLanguages;
    /**
     * The recommended-posts pipeline, when one is deployed (recommendations implements the port; feed imports nothing
     * from it). Null only for a unit test built with an older constructor; an absent bean or a failure means Discover
     * serves its own velocity window, as before.
     */
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.feed.api.DiscoverCandidates>
            discoverCandidates;

    /** The constructor before reading languages; Discover then ranks without a language preference. */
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
                       Clock clock,
                       com.nexora.posts.api.PostCandidates postCandidates,
                       com.nexora.posts.api.HashtagFollows hashtagFollows,
                       com.nexora.profiles.api.InterestProfile interests,
                       com.nexora.moderation.api.ReachLimits reachLimits,
                       com.nexora.communities.api.CommunityAccess communities,
                       org.springframework.beans.factory.ObjectProvider<com.nexora.platform.security.RiskScores>
                               riskScores,
                       RankingVariantSelector variants,
                       FeedExperimentRecorder experiment,
                       FeedConversationModel conversations,
                       org.springframework.beans.factory.ObjectProvider<com.nexora.posts.api.MutedKeywordFilter>
                               mutedKeywords) {
        this(timeline, pullAuthors, negativeSignals, seenMarkers, posts, hydration, socialGraph, privacy,
                contentSafety, ranker, rateLimiter, properties, clock, postCandidates, hashtagFollows, interests,
                reachLimits, communities, riskScores, variants, experiment, conversations, mutedKeywords, null);
    }

    /** The constructor before recommended posts; Discover then always serves its own velocity window. */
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
                       Clock clock,
                       com.nexora.posts.api.PostCandidates postCandidates,
                       com.nexora.posts.api.HashtagFollows hashtagFollows,
                       com.nexora.profiles.api.InterestProfile interests,
                       com.nexora.moderation.api.ReachLimits reachLimits,
                       com.nexora.communities.api.CommunityAccess communities,
                       org.springframework.beans.factory.ObjectProvider<com.nexora.platform.security.RiskScores>
                               riskScores,
                       RankingVariantSelector variants,
                       FeedExperimentRecorder experiment,
                       FeedConversationModel conversations,
                       org.springframework.beans.factory.ObjectProvider<com.nexora.posts.api.MutedKeywordFilter>
                               mutedKeywords,
                       com.nexora.identity.api.ContentLanguagePreferences readingLanguages) {
        this(timeline, pullAuthors, negativeSignals, seenMarkers, posts, hydration, socialGraph, privacy,
                contentSafety, ranker, rateLimiter, properties, clock, postCandidates, hashtagFollows, interests,
                reachLimits, communities, riskScores, variants, experiment, conversations, mutedKeywords,
                readingLanguages, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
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
                       Clock clock,
                       com.nexora.posts.api.PostCandidates postCandidates,
                       com.nexora.posts.api.HashtagFollows hashtagFollows,
                       com.nexora.profiles.api.InterestProfile interests,
                       com.nexora.moderation.api.ReachLimits reachLimits,
                       com.nexora.communities.api.CommunityAccess communities,
                       org.springframework.beans.factory.ObjectProvider<com.nexora.platform.security.RiskScores>
                               riskScores,
                       RankingVariantSelector variants,
                       FeedExperimentRecorder experiment,
                       FeedConversationModel conversations,
                       org.springframework.beans.factory.ObjectProvider<com.nexora.posts.api.MutedKeywordFilter>
                               mutedKeywords,
                       com.nexora.identity.api.ContentLanguagePreferences readingLanguages,
                       org.springframework.beans.factory.ObjectProvider<com.nexora.feed.api.DiscoverCandidates>
                               discoverCandidates) {
        this.discoverCandidates = discoverCandidates;
        this.readingLanguages = readingLanguages;
        this.conversations = conversations;
        this.mutedKeywords = mutedKeywords;
        this.riskScores = riskScores;
        this.variants = variants;
        this.experiment = experiment;
        this.postCandidates = postCandidates;
        this.hashtagFollows = hashtagFollows;
        this.interests = interests;
        this.reachLimits = reachLimits;
        this.communities = communities;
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
            case COMMUNITIES -> communities(viewer, before, capped);
            case DISCOVER -> discover(viewer, before, capped);
        };
    }

    // ------------------------------------------------------------------ COMMUNITIES

    /**
     * Posts from the communities the viewer is an active member of, newest first. Never ranked.
     *
     * <p>Read from {@code posts} through {@link com.nexora.posts.api.PostCandidates} rather than from the
     * materialised timeline, for two reasons: a member joining a community should see its recent history, which
     * fan-out never wrote into their timeline, and membership must be <em>current</em> — the viewer's memberships
     * are resolved on every request, so leaving a community takes its posts out of this feed at once. A left
     * {@code PUBLIC} community's posts would otherwise still pass the hydration gate, because anybody may read a
     * public community.
     *
     * <p>Every candidate is then hydrated through the full privacy gate, which applies each community's container
     * rule and each author's audience and blocks — a member still does not see a post its author addressed to their
     * friends. Hidden posts and hidden authors are dropped first, as on every feed.
     */
    private Page communities(NexoraPrincipal viewer, Instant before, int limit) {
        UUID viewerId = viewer.userId();
        List<UUID> memberships = communities.membershipsOf(viewerId, MEMBERSHIP_LIMIT);
        if (memberships.isEmpty()) {
            return new Page(FeedKind.COMMUNITIES, List.of(), null, 0, 0);
        }

        Set<UUID> hiddenPosts = new HashSet<>(negativeSignals.hiddenPostIds(viewerId));
        Set<UUID> hiddenAuthors = new HashSet<>(negativeSignals.hiddenAuthorIds(viewerId));

        List<com.nexora.posts.api.PostCandidates.Candidate> fetched =
                postCandidates.communityPosts(memberships, before, limit * OVERFETCH_FACTOR);

        Map<UUID, Cand> ordered = new LinkedHashMap<>();
        for (com.nexora.posts.api.PostCandidates.Candidate candidate : fetched) {
            if (hiddenPosts.contains(candidate.postId()) || hiddenAuthors.contains(candidate.authorId())) {
                continue;
            }
            ordered.putIfAbsent(candidate.postId(), Cand.of(candidate, TimelineEntryEntity.Source.COMMUNITY));
        }
        List<UUID> ids = ordered.keySet().stream().limit(limit).toList();
        List<PostView> hydrated = hydration.hydrate(viewer, ids);

        // The cursor comes from the last candidate this page *considered*, not the last one hydration kept. A page
        // whose candidates were all withheld from this viewer (another author's friends-only post in a room they
        // share) would otherwise have no last item, return a null cursor, and end the feed while older posts
        // remain. More remain when the candidate read was full or this page did not use every survivor.
        boolean more = fetched.size() >= limit * OVERFETCH_FACTOR || ordered.size() > ids.size();
        Instant next = null;
        if (more && !fetched.isEmpty()) {
            next = ids.isEmpty()
                    ? fetched.get(fetched.size() - 1).createdAt()
                    : ordered.get(ids.get(ids.size() - 1)).createdAt();
        }
        // followedSharePercent is 0 by definition: this feed is made of rooms, not follows.
        return new Page(FeedKind.COMMUNITIES, hydrated, next, 0, 0);
    }

    /** Additive chronological Communities continuation over the same current membership and candidate port. */
    @Transactional(readOnly = true)
    public ChronologicalSlice readCommunityPage(NexoraPrincipal viewer, ChronologicalBoundary after, int limit) {
        UUID viewerId = viewer.userId();
        int size = Math.min(Math.max(limit, 1), limits.pageSizeMax());
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS, RateLimiter.userKey(viewerId));
        List<UUID> memberships = communities.membershipsOf(viewerId, MEMBERSHIP_LIMIT);
        if (memberships.isEmpty()) {
            return new ChronologicalSlice(List.of(), null, 0);
        }
        Set<UUID> hiddenPosts = new HashSet<>(negativeSignals.hiddenPostIds(viewerId));
        Set<UUID> hiddenAuthors = new HashSet<>(negativeSignals.hiddenAuthorIds(viewerId));
        List<PostView> visible = new ArrayList<>(size + 1);
        Map<UUID, com.nexora.posts.api.PostCandidates.Candidate> visibleCandidates = new LinkedHashMap<>();
        ChronologicalBoundary scan = after;
        int scanned = 0;
        while (scanned < CHRONOLOGICAL_SCAN_MAX) {
            int take = Math.min(CHRONOLOGICAL_SCAN_BATCH, CHRONOLOGICAL_SCAN_MAX - scanned);
            List<com.nexora.posts.api.PostCandidates.Candidate> fetched = scan == null
                    ? postCandidates.communityPosts(memberships, null, take + 1)
                    : postCandidates.communityPostsKeyset(memberships, scan.createdAt(), scan.postId(), take + 1);
            boolean more = fetched.size() > take;
            var window = more ? fetched.subList(0, take) : fetched;
            var ordered = new LinkedHashMap<UUID, com.nexora.posts.api.PostCandidates.Candidate>();
            for (var candidate : window) {
                if (!hiddenPosts.contains(candidate.postId()) && !hiddenAuthors.contains(candidate.authorId())) {
                    ordered.putIfAbsent(candidate.postId(), candidate);
                }
            }
            // Communities has never applied the keyword mute filter on this surface. Preserve that policy
            // and the existing full hydration gate; do not introduce a new exclusion or ranking.
            Map<UUID, PostView> projected = new HashMap<>();
            hydration.hydrate(viewer, List.copyOf(ordered.keySet()))
                    .forEach(item -> projected.putIfAbsent(item.id(), item));
            for (UUID id : ordered.keySet()) {
                PostView item = projected.get(id);
                if (item != null) {
                    visible.add(item);
                    visibleCandidates.put(id, ordered.get(id));
                }
            }
            if (visible.size() > size) {
                return communitySlice(visible.subList(0, size), visibleCandidates, true);
            }
            if (!more) {
                return communitySlice(visible, visibleCandidates, false);
            }
            var last = window.getLast();
            scan = new ChronologicalBoundary(last.createdAt(), last.postId());
            scanned += window.size();
        }
        if (visible.isEmpty()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return communitySlice(visible, visibleCandidates, true);
    }

    private static ChronologicalSlice communitySlice(List<PostView> items,
            Map<UUID, com.nexora.posts.api.PostCandidates.Candidate> candidates, boolean more) {
        ChronologicalBoundary next = null;
        if (more) {
            var last = candidates.get(items.getLast().id());
            next = new ChronologicalBoundary(last.createdAt(), last.postId());
        }
        return new ChronologicalSlice(List.copyOf(items), next, 0);
    }

    // ------------------------------------------------------------------ DISCOVER

    /**
     * Recommended public posts from accounts the viewer does not follow.
     *
     * <h2>What is excluded, before anything is ranked</h2>
     * <ul>
     *   <li>the viewer's own posts, and posts by anybody they follow or are friends with — discover is for people
     *       they have not chosen, and a followed account's post is already in their other feeds;</li>
     *   <li>authors they have blocked or who have blocked them, and authors they have muted (a mute is a request
     *       not to be shown somebody, which a recommendation would ignore by definition);</li>
     *   <li>posts and authors they have hidden from their feed, and authors they recently marked
     *       "not interested";</li>
     *   <li>anything carrying a moderation label at all — sensitive, age-restricted, removed or under review — and
     *       anything under a reach limit. On the home feed those are demotions; here they are exclusions, because
     *       every appearance on this surface is pure reach and a demotion would still be amplification.</li>
     * </ul>
     *
     * <h2>Paging is by window</h2>
     * Candidates are the recent public posts in a window below {@code before} (the {@link #DISCOVER_LOOKBACK}
     * before the first page), ranked by {@link DiscoverRanker}. {@code nextCursor} is the oldest candidate the
     * window reached, so the next page ranks the next-older window. Posts the ranking left below the page cut in
     * one window are not revisited — this is a sample of what is moving, not an exhaustive list, and it is the
     * one feed where that is the right trade.
     *
     * <p>Every survivor is hydrated through the privacy gate like any other feed.
     *
     * <h2>Recommended posts first, this window as the fallback</h2>
     * When a {@link com.nexora.feed.api.DiscoverCandidates} is deployed (recommendations' POSTS pipeline, brief §48)
     * its ordered ids are what this page hydrates, and its {@code rankingVersion} is reported. The cursor is the same
     * {@code before} instant either way, so a page served by one path can be followed by a page from the other. If
     * the pipeline throws, the velocity window below serves the page instead — logged and counted
     * ({@code nexora.feed.discover.fallback}), the same degrade-rather-than-fail rule as the home ranker's fallback.
     */
    private Page discover(NexoraPrincipal viewer, Instant before, int limit) {
        com.nexora.feed.api.DiscoverCandidates recommended =
                discoverCandidates == null ? null : discoverCandidates.getIfAvailable();
        if (recommended != null) {
            try {
                com.nexora.feed.api.DiscoverCandidates.Selection selection =
                        recommended.select(viewer, before, limit);
                if (selection != null) {
                    List<PostView> hydrated = hydration.hydrate(viewer, selection.postIds());
                    return new Page(FeedKind.DISCOVER, hydrated, selection.nextCursor(), 0,
                            selection.rankingVersion());
                }
            } catch (RuntimeException e) {
                log.warn("Recommended posts failed for a discover page; serving the velocity window: {}",
                        e.toString());
                experiment.discoverFallback();
            }
        }
        return velocityDiscover(viewer, before, limit);
    }

    /** Discover's own candidate window, ranked by {@link DiscoverRanker}: the behaviour before recommended posts. */
    private Page velocityDiscover(NexoraPrincipal viewer, Instant before, int limit) {
        UUID viewerId = viewer.userId();
        Instant now = clock.instant();
        Instant upper = before == null || before.isAfter(now) ? now : before;
        Instant since = upper.minus(DISCOVER_LOOKBACK);

        List<com.nexora.posts.api.PostCandidates.Candidate> window =
                postCandidates.discoverPosts(upper, since, limit * DISCOVER_OVERFETCH);
        if (window.isEmpty()) {
            return new Page(FeedKind.DISCOVER, List.of(), null, 0, DiscoverRanker.VERSION);
        }
        // The window's lower edge is the next cursor only when the window was full; a short window means the
        // lookback is exhausted and the feed ends.
        Instant nextCursor = window.size() >= limit * DISCOVER_OVERFETCH
                ? window.get(window.size() - 1).createdAt()
                : null;

        Set<UUID> hiddenPosts = new HashSet<>(negativeSignals.hiddenPostIds(viewerId));
        Set<UUID> hiddenAuthors = new HashSet<>(negativeSignals.hiddenAuthorIds(viewerId));

        Set<UUID> authorIds = new LinkedHashSet<>();
        window.forEach(candidate -> authorIds.add(candidate.authorId()));
        Map<UUID, Relationship> relationships = socialGraph.relationships(viewerId, authorIds);
        Set<UUID> blocked = socialGraph.blockedAmong(viewerId, authorIds);
        // "Not interested" is a demotion on the home feed and an exclusion here, for the reason labels are: every
        // appearance on discover is pure reach. Any recent signal against an author, one query for the window.
        Set<UUID> notInterested = new HashSet<>();
        for (Object[] row : negativeSignals.notInterestedCounts(
                viewerId, authorIds, now.minus(NEGATIVE_SIGNAL_WINDOW))) {
            notInterested.add((UUID) row[0]);
        }

        List<com.nexora.posts.api.PostCandidates.Candidate> eligible = new ArrayList<>(window.size());
        for (com.nexora.posts.api.PostCandidates.Candidate candidate : window) {
            UUID authorId = candidate.authorId();
            Relationship relationship = relationships.get(authorId);
            boolean chosen = relationship != null && (relationship.self() || relationship.viewerFollowsTarget()
                    || relationship.friends() || relationship.viewerMutedTarget() || relationship.blocked());
            if (authorId.equals(viewerId) || chosen || blocked.contains(authorId)
                    || hiddenPosts.contains(candidate.postId()) || hiddenAuthors.contains(authorId)
                    || notInterested.contains(authorId)) {
                continue;
            }
            eligible.add(candidate);
        }
        if (eligible.isEmpty()) {
            return new Page(FeedKind.DISCOVER, List.of(), nextCursor, 0, DiscoverRanker.VERSION);
        }

        List<UUID> eligibleIds = eligible.stream().map(com.nexora.posts.api.PostCandidates.Candidate::postId)
                .toList();
        Map<UUID, ContentSafety.Label> labels = contentSafety.labelsFor(ContentSafety.ContentType.POST, eligibleIds);
        Set<UUID> limited = reachLimits.limitedAmong(ContentSafety.ContentType.POST, eligibleIds);
        Map<UUID, Double> interest = interestFor(viewerId, eligibleIds);
        // One read per page. A soft preference: it multiplies the score of a post in one of these languages and
        // removes nothing (DiscoverRanker's class comment).
        Set<String> reads = readingLanguagesOf(viewerId);

        record Scored(com.nexora.posts.api.PostCandidates.Candidate candidate, double score) {
        }
        List<Scored> scored = new ArrayList<>(eligible.size());
        Map<UUID, Integer> perAuthor = new HashMap<>();
        for (com.nexora.posts.api.PostCandidates.Candidate candidate : eligible) {
            if (labels.containsKey(candidate.postId()) || limited.contains(candidate.postId())) {
                continue;
            }
            scored.add(new Scored(candidate, DiscoverRanker.score(candidate.reactionCount(),
                    candidate.commentCount(), candidate.shareCount(), candidate.createdAt(), now,
                    interest.getOrDefault(candidate.postId(), 0.0),
                    DiscoverRanker.readsLanguage(candidate.language(), reads))));
        }
        scored.sort((a, b) -> {
            int byScore = Double.compare(b.score(), a.score());
            return byScore != 0 ? byScore : b.candidate().createdAt().compareTo(a.candidate().createdAt());
        });

        // At most two posts per author on a page: a surface for discovering people should show several of them.
        Map<UUID, Cand> ordered = new LinkedHashMap<>();
        for (Scored entry : scored) {
            if (ordered.size() >= limit) {
                break;
            }
            UUID authorId = entry.candidate().authorId();
            if (perAuthor.merge(authorId, 1, Integer::sum) > DISCOVER_PER_AUTHOR) {
                continue;
            }
            ordered.put(entry.candidate().postId(),
                    Cand.of(entry.candidate(), TimelineEntryEntity.Source.RECOMMENDED));
        }

        List<PostView> hydrated = hydration.hydrate(viewer, List.copyOf(ordered.keySet()));
        return new Page(FeedKind.DISCOVER, hydrated, nextCursor, 0, DiscoverRanker.VERSION);
    }

    /**
     * The viewer's content languages, as a set of primary subtags. Empty when none are listed or the read fails: a
     * preference that cannot be read degrades to version 1's order rather than failing the page.
     */
    private Set<String> readingLanguagesOf(UUID viewerId) {
        if (readingLanguages == null) {
            return Set.of();
        }
        try {
            return Set.copyOf(readingLanguages.of(viewerId).contentLanguages());
        } catch (RuntimeException e) {
            log.warn("Could not read content languages for discover; ranking without them: {}", e.toString());
            return Set.of();
        }
    }

    /**
     * Normalised tag overlap between each post and the viewer's followed and implied hashtags.
     *
     * <p>Three reads for the whole candidate set whatever its size — the viewer's followed tags, the tags their
     * interests imply, and every candidate's tags in one batched query — which is the property that keeps the
     * interest term off the per-candidate path.
     */
    private Map<UUID, Double> interestFor(UUID viewerId, java.util.Collection<UUID> postIds) {
        if (postIds.isEmpty()) {
            return Map.of();
        }
        Set<String> followed = hashtagFollows.followedTags(viewerId, FOLLOWED_TAG_LIMIT);
        Set<String> implied = interests.impliedHashtags(viewerId);
        if (followed.isEmpty() && implied.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Set<String>> tags = postCandidates.hashtagsOf(postIds);
        Map<UUID, Double> interest = new HashMap<>();
        tags.forEach((postId, postTags) -> {
            double overlap = FeedInterest.overlap(postTags, followed, implied);
            if (overlap > 0) {
                interest.put(postId, overlap);
            }
        });
        return interest;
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

        RankingVariant variant = variants.variantFor(viewer);
        Ranked ranked = rankWithFallback(viewer, candidates.values(), variant);
        List<PostView> hydrated = hydration.hydrate(viewer,
                withoutMutedKeywords(viewerId, ranked.postIds(), limit));

        Page built = page(FeedKind.HOME, hydrated, candidates);
        if (ranked.variant() != null) {
            experiment.pageServed(ranked.variant(), hydrated.size());
        }
        // The version reports what actually ordered the page: the treatment's weight set, control's, or 0 when both
        // failed and the page is chronological — so a fallback is visible to the client and to metrics.
        int version = ranked.variant() == null ? 0 : ranker.weightsVersion(ranked.variant());
        return new Page(built.kind(), built.items(), built.nextCursor(), built.followedSharePercent(), version);
    }

    // Additive HOME continuation helpers. The legacy home method above is deliberately unchanged.
    record RankedHomeWindow(List<UUID> ids, int version, RankingVariant variant) {}
    record RankedHomeSelection(List<UUID> ids, int consumed) {}

    RankedHomeWindow rankCurrentHomeWindow(NexoraPrincipal viewer, List<UUID> orderedIds) {
        Map<UUID, Cand> candidates = currentHomeCandidates(viewer, orderedIds);
        RankingVariant selected = variants.variantFor(viewer);
        if (candidates.isEmpty()) {
            // A short/empty first window may still have a continuation. Announce the selected policy
            // so a later nonempty window cannot manufacture a different ranking version.
            RankingVariant variant = selected == null ? RankingVariant.CONTROL : selected;
            return new RankedHomeWindow(List.of(), ranker.weightsVersion(variant), variant);
        }
        Ranked ranked = rankWithFallback(viewer, candidates.values(), selected);
        int version = ranked.variant() == null ? 0 : ranker.weightsVersion(ranked.variant());
        return new RankedHomeWindow(ranked.postIds(), version, ranked.variant());
    }

    RankedHomeWindow rankPinnedHomeWindow(NexoraPrincipal viewer, List<UUID> orderedIds,
                                           int version, RankingVariant variant) {
        requirePinnedHomePolicy(viewer, version, variant);
        Map<UUID, Cand> candidates = currentHomeCandidates(viewer, orderedIds);
        if (variant == null) {
            return new RankedHomeWindow(chronologicalOrder(candidates.values()), version, null);
        }
        try {
            return new RankedHomeWindow(candidates.isEmpty() ? List.of() : rank(viewer, candidates.values(), variant),
                    version, variant);
        } catch (RuntimeException e) {
            // A later failed rank is retryable with the same continuation, not a mixed-version fallback.
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
    }

    void requirePinnedHomePolicy(NexoraPrincipal viewer, int version, RankingVariant variant) {
        if (variant == null) {
            if (version != 0) {
                throw new NexoraException(ErrorCode.INVALID_CURSOR);
            }
        } else if (ranker.weightsVersion(variant) != version
                || variant == RankingVariant.TREATMENT && variants.variantFor(viewer) != RankingVariant.TREATMENT) {
            throw new NexoraException(ErrorCode.INVALID_CURSOR);
        }
    }

    /**
     * Select from the bounded rank-ordered remainder using the current ordinary hide/keyword filters.
     * An examined item is retired for this session, but a not-yet-examined suffix stays available.
     */
    RankedHomeSelection selectCurrentHomePage(NexoraPrincipal viewer, List<UUID> pending, int limit) {
        int examined = Math.min(pending.size(), com.nexora.posts.api.MutedKeywordFilter.MAX_POSTS_PER_CALL);
        List<UUID> prefix = pending.subList(0, examined);
        Map<UUID, Cand> candidates = currentHomeCandidates(viewer, prefix);
        List<UUID> selected = withoutMutedKeywords(viewer.userId(), List.copyOf(candidates.keySet()), limit);
        int consumed = selected.size() >= limit ? prefix.indexOf(selected.getLast()) + 1 : examined;
        return new RankedHomeSelection(selected, consumed);
    }

    /** Re-project the planned membership on every read, including replay. No rendered content is stored. */
    Page renderCurrentHomePage(NexoraPrincipal viewer, List<UUID> planned, int version) {
        Map<UUID, Cand> candidates = currentHomeCandidates(viewer, planned);
        List<UUID> ids = withoutMutedKeywords(viewer.userId(), List.copyOf(candidates.keySet()), planned.size());
        Page built = page(FeedKind.HOME, hydration.hydrate(viewer, ids), candidates);
        return new Page(built.kind(), built.items(), null, built.followedSharePercent(), version);
    }

    void rankedHomePageServed(RankingVariant variant, int size) {
        if (variant != null) {
            experiment.pageServed(variant, size);
        }
    }

    private Map<UUID, Cand> currentHomeCandidates(NexoraPrincipal viewer, List<UUID> orderedIds) {
        Map<UUID, Cand> candidates = new LinkedHashMap<>();
        if (orderedIds.isEmpty()) {
            return candidates;
        }
        UUID viewerId = viewer.userId();
        Set<UUID> hiddenPosts = new HashSet<>(negativeSignals.hiddenPostIds(viewerId));
        Set<UUID> hiddenAuthors = new HashSet<>(negativeSignals.hiddenAuthorIds(viewerId));
        Map<UUID, TimelineEntryEntity> current = new HashMap<>();
        for (TimelineEntryEntity row : timeline.currentRankedHomeRows(viewerId, orderedIds)) {
            current.put(row.getPostId(), row);
        }
        for (UUID id : orderedIds) {
            TimelineEntryEntity row = current.get(id);
            if (row != null && !hiddenPosts.contains(id) && !hiddenAuthors.contains(row.getAuthorId())) {
                candidates.putIfAbsent(id, Cand.of(row));
            }
        }
        return candidates;
    }

    /** What ordered a page: the variant whose weights ranked it, or null for the chronological last resort. */
    private record Ranked(List<UUID> postIds, RankingVariant variant) {
    }

    /**
     * Ranks with the viewer's variant, degrading instead of failing (brief §50).
     *
     * <p>TREATMENT that throws is retried as CONTROL — the heuristic ranker every viewer had before the experiment —
     * and CONTROL that throws falls back to newest first over the same candidates, which were already filtered for
     * hides. A home feed is never an error because a ranking input (interest, risk, labels) was unavailable. Every
     * fallback is counted ({@code nexora.feed.ranking.fallback}) and logged.
     *
     * <p>A page that fell back from TREATMENT is recorded as CONTROL: it was ranked by control's weights, and
     * attributing it to TREATMENT would charge the experiment for impressions it did not produce.
     */
    private Ranked rankWithFallback(NexoraPrincipal viewer, java.util.Collection<Cand> candidates,
                                    RankingVariant variant) {
        if (variant == RankingVariant.TREATMENT) {
            try {
                return new Ranked(rank(viewer, candidates, RankingVariant.TREATMENT), RankingVariant.TREATMENT);
            } catch (RuntimeException e) {
                log.warn("Personalised ranking failed for a home page; falling back to control: {}", e.toString());
                experiment.fallback(RankingVariant.TREATMENT, RankingVariant.CONTROL.name());
            }
        }
        try {
            return new Ranked(rank(viewer, candidates, RankingVariant.CONTROL), RankingVariant.CONTROL);
        } catch (RuntimeException e) {
            log.error("Home feed ranking failed; serving the candidates newest first", e);
            experiment.fallback(RankingVariant.CONTROL, "CHRONOLOGICAL");
            return new Ranked(chronologicalOrder(candidates), null);
        }
    }

    /** Newest first with the id as tie-break, the same order the timeline index serves. */
    private static List<UUID> chronologicalOrder(java.util.Collection<Cand> candidates) {
        List<Cand> ordered = new ArrayList<>(candidates);
        ordered.sort((a, b) -> {
            int byTime = b.createdAt().compareTo(a.createdAt());
            return byTime != 0 ? byTime : b.postId().compareTo(a.postId());
        });
        return ordered.stream().map(Cand::postId).toList();
    }

    /**
     * Scores and orders candidates.
     *
     * <p>Relationships and negative-signal counts are loaded once for the whole candidate set, not per
     * candidate. Per-candidate loading is the N+1 that makes a feed page slow in a way that only shows up with
     * real follow graphs, and {@code QueryCountAssertion} is meant to fail the build over it.
     */
    private List<UUID> rank(NexoraPrincipal viewer, java.util.Collection<Cand> candidates, RankingVariant variant) {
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

        // Reach limits and interest, each one batched read for the whole candidate set like everything above.
        Set<UUID> reachLimited = postIds.isEmpty()
                ? Set.of()
                : reachLimits.limitedAmong(ContentSafety.ContentType.POST, postIds);
        Map<UUID, Double> interest = interestFor(viewerId, postIds);

        // The spam term's two inputs, each one batched read for the whole candidate set: the authors' computed
        // account risk and which posts link to a SUSPICIOUS domain. Both fail soft to "no evidence".
        Map<UUID, Double> authorRisk = authorRisk(authorIds);
        Set<UUID> suspiciousLinks = suspiciousLinks(postIds);

        // The conversation term: one in-memory snapshot for the page (refreshed at most every ten minutes), then a
        // map lookup per candidate. An unavailable model is the empty snapshot, which scores zero.
        FeedConversationModel.Snapshot conversation = conversations.current();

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
                    safetyOf(labels.get(candidate.postId()), reachLimited.contains(candidate.postId())),
                    interest.getOrDefault(candidate.postId(), 0.0),
                    FeedRanker.spamOf(authorRisk.getOrDefault(candidate.authorId(), 0.0),
                            suspiciousLinks.contains(candidate.postId())),
                    conversation.feature(relationships.get(candidate.authorId()),
                            candidate.source() == null ? null : candidate.source().name()));

            scored.add(new Scored(candidate.postId(), ranker.score(input, now, variant), candidate.createdAt()));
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
    private Map<UUID, Double> authorRisk(Set<UUID> authorIds) {
        com.nexora.platform.security.RiskScores source = riskScores.getIfAvailable();
        if (source == null || authorIds.isEmpty()) {
            return Map.of();
        }
        return source.riskOf(authorIds);
    }

    private Set<UUID> suspiciousLinks(Set<UUID> postIds) {
        if (postIds.isEmpty()) {
            return Set.of();
        }
        try {
            return postCandidates.suspiciousLinkAmong(postIds);
        } catch (RuntimeException e) {
            return Set.of();
        }
    }

    private static FeedRanker.Safety safetyOf(ContentSafety.Label label, boolean reachLimited) {
        if (label == null) {
            return reachLimited ? new FeedRanker.Safety(false, false, true) : FeedRanker.Safety.NONE;
        }
        return new FeedRanker.Safety(label.interstitial(), label.requiresAdult(), reachLimited);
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

        List<UUID> ids = withoutMutedKeywords(viewerId, List.copyOf(ordered.keySet()), limit);
        Page built = page(kind, hydration.hydrate(viewer, ids), ordered);
        if (built.items().isEmpty() && !ordered.isEmpty() && entries.size() >= limit * OVERFETCH_FACTOR) {
            // Every candidate in this window was keyword-muted or withheld: page on from the window's oldest
            // candidate rather than ending the feed while older posts remain.
            Instant oldest = entries.get(entries.size() - 1).getPostCreatedAt();
            return new Page(kind, List.of(), oldest, built.followedSharePercent(), built.rankingVersion());
        }
        return built;
    }

    static final int CHRONOLOGICAL_SCAN_MAX = 500;
    private static final int CHRONOLOGICAL_SCAN_BATCH = 100;

    record ChronologicalBoundary(Instant createdAt, UUID postId) { }

    record ChronologicalSlice(List<PostView> items, ChronologicalBoundary next, int followedSharePercent) { }

    /**
     * Additive signed continuation input. Keep the legacy timestamp path unchanged. Only a currently returned
     * post can become the client boundary; raw candidates advance this request's bounded scan only.
     */
    @Transactional(readOnly = true)
    public ChronologicalSlice readChronologicalPage(NexoraPrincipal viewer, FeedKind kind,
            ChronologicalBoundary after, int limit) {
        if (kind != FeedKind.FOLLOWING && kind != FeedKind.FRIENDS) {
            throw new IllegalArgumentException("Not a chronological relationship feed.");
        }
        UUID viewerId = viewer.userId();
        int size = Math.min(Math.max(limit, 1), limits.pageSizeMax());
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS, RateLimiter.userKey(viewerId));
        List<UUID> authorIds = kind == FeedKind.FRIENDS
                ? socialGraph.friendIds(viewerId, config.pullAuthorLimit())
                : socialGraph.activeFolloweeIdsByReach(viewerId, config.pullAuthorLimit());
        if (authorIds.isEmpty()) {
            return new ChronologicalSlice(List.of(), null, 100);
        }

        Set<UUID> hiddenPosts = new HashSet<>(negativeSignals.hiddenPostIds(viewerId));
        Set<UUID> hiddenAuthors = new HashSet<>(negativeSignals.hiddenAuthorIds(viewerId));
        List<PostView> visible = new ArrayList<>(size + 1);
        Map<UUID, Cand> candidates = new LinkedHashMap<>();
        ChronologicalBoundary scan = after;
        int scanned = 0;
        while (scanned < CHRONOLOGICAL_SCAN_MAX) {
            int take = Math.min(CHRONOLOGICAL_SCAN_BATCH, CHRONOLOGICAL_SCAN_MAX - scanned);
            List<TimelineEntryEntity> fetched = scan == null
                    ? timeline.findByAuthorsFirstPage(viewerId, authorIds, Limit.of(take + 1))
                    : timeline.findByAuthorsKeysetAfter(viewerId, authorIds, scan.createdAt(), scan.postId(), take + 1);
            boolean more = fetched.size() > take;
            List<TimelineEntryEntity> window = more ? fetched.subList(0, take) : fetched;
            var ordered = new LinkedHashMap<UUID, Cand>();
            for (TimelineEntryEntity entry : window) {
                if (!hiddenPosts.contains(entry.getPostId()) && !hiddenAuthors.contains(entry.getAuthorId())) {
                    ordered.putIfAbsent(entry.getPostId(), Cand.of(entry));
                }
            }
            List<UUID> ids = withoutMutedKeywords(viewerId, List.copyOf(ordered.keySet()), take);
            Map<UUID, PostView> projected = new HashMap<>();
            hydration.hydrate(viewer, ids).forEach(item -> projected.putIfAbsent(item.id(), item));
            for (UUID id : ids) {
                PostView item = projected.get(id);
                if (item != null) {
                    visible.add(item);
                    candidates.put(id, ordered.get(id));
                }
            }
            if (visible.size() > size) {
                return chronologicalSlice(kind, visible.subList(0, size), candidates, true);
            }
            if (!more) {
                return chronologicalSlice(kind, visible, candidates, false);
            }
            TimelineEntryEntity last = window.getLast();
            scan = new ChronologicalBoundary(last.getPostCreatedAt(), last.getPostId());
            scanned += window.size();
        }
        if (visible.isEmpty()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return chronologicalSlice(kind, visible, candidates, true);
    }

    private ChronologicalSlice chronologicalSlice(FeedKind kind, List<PostView> items,
            Map<UUID, Cand> candidates, boolean more) {
        ChronologicalBoundary next = null;
        if (more) {
            Cand last = candidates.get(items.getLast().id());
            next = new ChronologicalBoundary(last.createdAt(), last.postId());
        }
        return new ChronologicalSlice(List.copyOf(items), next, page(kind, items, candidates).followedSharePercent());
    }

    /**
     * The first {@code limit} ids, in order, that are not keyword-muted for this viewer.
     *
     * <h2>Bounded, and read-time</h2>
     * Only the first {@link com.nexora.posts.api.MutedKeywordFilter#MAX_POSTS_PER_CALL} ids are examined — one call,
     * one keyword read, one projection read for the window, whatever the candidate set — and ids past the window are
     * not served from this page. A feed page is at most {@code pageSizeMax} (100), so the window always covers a full
     * page plus the over-fetch that absorbs muted posts. Nothing is written: a mute changes what this viewer is shown
     * on the next read, and unmuting brings the posts back at once.
     *
     * <h2>Not a visibility decision</h2>
     * This only removes ids; hydration still applies the full privacy gate to what is left, so a keyword mute can
     * never make something visible and is never used in place of the gate.
     *
     * <p>Fails open, with a warning: a mute-list outage shows a muted post, which the viewer can hide, rather than
     * failing their feed.
     */
    private List<UUID> withoutMutedKeywords(UUID viewerId, List<UUID> orderedIds, int limit) {
        if (orderedIds.isEmpty()) {
            return List.of();
        }
        int window = Math.min(orderedIds.size(), com.nexora.posts.api.MutedKeywordFilter.MAX_POSTS_PER_CALL);
        List<UUID> examined = orderedIds.subList(0, window);
        com.nexora.posts.api.MutedKeywordFilter filter = mutedKeywords.getIfAvailable();
        Set<UUID> muted = Set.of();
        if (filter != null) {
            try {
                muted = filter.mutedAmong(viewerId, examined);
            } catch (RuntimeException e) {
                log.warn("Keyword mutes unavailable for a feed page; serving it unfiltered: {}", e.toString());
            }
        }
        List<UUID> kept = new ArrayList<>(Math.min(limit, window));
        for (UUID id : examined) {
            if (kept.size() >= limit) {
                break;
            }
            if (!muted.contains(id)) {
                kept.add(id);
            }
        }
        return kept;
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
        // Only new markers: a re-report is not a new impression here any more than in the post's count.
        if (recorded > 0 && variants.experimentEnabled()) {
            experiment.impressions(variants.variantFor(actor), recorded);
        }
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

        // A repeat tap on the same post is one decision while its existing signal still shades ranking.
        // The transaction lock covers the committed existence check and insert, including simultaneous taps.
        // An expired signal does not prevent a fresh decision; a different post remains a different intent.
        if (signal == NegativeSignalEntity.Signal.NOT_INTERESTED && postId != null) {
            negativeSignals.lockNotInterested(viewerId, postId);
        }
        Instant now = clock.instant();
        boolean already = switch (signal) {
            case NOT_INTERESTED -> postId != null
                    && negativeSignals.existsByUserIdAndSignalAndPostIdAndCreatedAtAfter(
                            viewerId, signal, postId, now.minus(NEGATIVE_SIGNAL_WINDOW));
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
                feedKind == null ? null : feedKind.name(), now));
        // Attributed to the viewer's variant, whatever surface it came from: the bucketing is per account, so the
        // dilution from non-home surfaces is the same in both arms and the comparison stays fair.
        if (variants.experimentEnabled()) {
            experiment.negativeSignal(variants.variantFor(actor), signal);
        }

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
        //
        // HOME only. The floor is a promise about the ranked mixed feed (FeedKind.HOME's own comment); the
        // communities feed is made of rooms rather than follows, and warning on every page of it would bury the
        // one breach that matters under ones that are the feed working as designed.
        if (kind == FeedKind.HOME && percent < config.minFollowedSharePercent() && !items.isEmpty()) {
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

        static Cand of(com.nexora.posts.api.PostCandidates.Candidate candidate, TimelineEntryEntity.Source source) {
            return new Cand(candidate.postId(), candidate.authorId(), candidate.createdAt(), source,
                    candidate.reactionCount(), candidate.commentCount());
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
