package com.nexora.recommendations.domain;

import com.nexora.comments.api.CommentedPosts;
import com.nexora.communities.api.CommunityAccess;
import com.nexora.feed.api.FeedNegativeSignals;
import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.identity.api.ContentLanguages;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.moderation.api.ReachLimits;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.HashtagFollows;
import com.nexora.posts.api.MutedKeywordFilter;
import com.nexora.posts.api.PostCandidates;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.api.TelemetryConsent;
import com.nexora.reactions.api.ReactedPosts;
import com.nexora.recommendations.api.RecommendationDomain;
import com.nexora.recommendations.api.RecommendationView;
import com.nexora.recommendations.domain.PostRecommendationRanker.Source;
import com.nexora.recommendations.infrastructure.ImpressionRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Recommended posts (brief §48): candidate generation → retrieval → ranking → policy and safety filtering →
 * diversity → the page.
 *
 * <h2>Four candidate sources</h2>
 * <ol>
 *   <li><b>Friends-of-follows</b> — public posts by accounts the viewer's follows follow. Walked only through follows
 *       whose own following list the viewer may see ({@code privacy.graph.following_list_visibility} of
 *       {@code EVERYONE} or {@code FOLLOWERS}), so the candidate set never reflects a list its owner hid.</li>
 *   <li><b>Interests</b> — public posts carrying a hashtag the viewer follows, or one on a <em>public</em> post they
 *       reacted to or commented on in the last {@value #ENGAGEMENT_WINDOW_DAYS} days.</li>
 *   <li><b>Communities</b> — public posts in communities the viewer is an active member of.</li>
 *   <li><b>Global</b> — the public velocity window Discover always had. The fallback, and the only source for a
 *       viewer without personalisation consent.</li>
 * </ol>
 * The first three are personalised and run only when {@link TelemetryConsent} permits
 * {@link ConsentPurpose#PERSONALISATION} — the single enforcement path for
 * {@code privacy.data.personalised_recommendations}
 * (explicit choice, consent ledger, regional default, and never for a minor). Without it the page is global
 * candidates ranked by velocity and the viewer's content languages, which are a reading preference rather than a
 * profile.
 *
 * <h2>Only public content, only the viewer's own signals</h2>
 * Every candidate read selects {@code PUBLIC} originals in the query ({@code PostCandidates}), and engagement-derived
 * tags come from {@code publicHashtagsOf}, so a friends-only post the viewer reacted to never becomes an input.
 * Nothing is written by this class — no feature row, no profile — and nothing about one viewer is read to rank for
 * another beyond the public follow edges named above.
 *
 * <h2>What is excluded, before ranking</h2>
 * The viewer's own posts; posts by anybody they follow or are friends with (those are Home and Following); authors
 * blocked either way, muted, restricted by the viewer or restricting the viewer; posts and authors hidden from their
 * feed and authors marked "not interested" in the last 90 days ({@code feed.api.FeedNegativeSignals}); posts
 * dismissed through {@code POST /recommendations/POSTS/{id}/dismiss}; anything reach-limited; anything whose
 * moderation label the viewer's settings do not admit ({@link SafetyPolicy}); and keyword-muted posts. Every
 * surviving id is still hydrated through the full privacy gate by the caller.
 *
 * <h2>Paging</h2>
 * The cursor is an instant, the same as every feed's {@code before}. Each source reads newest first below it; the
 * page's lower edge is the newest "oldest row" among the sources that filled their read, and candidates older than
 * that edge are left for the next page. So pages never overlap and a dense source cannot starve a sparse one of the
 * window it has not reached yet. The window is anchored on now: nothing older than
 * {@link PostRecommendationProperties#lookbackDays()} days is a candidate.
 */
@Component
@EnableConfigurationProperties(PostRecommendationProperties.class)
public class PostCandidateGenerator {

    private static final Logger log = LoggerFactory.getLogger(PostCandidateGenerator.class);

    /** A page, whatever the caller asks for. */
    static final int PAGE_MAX = 100;
    /** Candidates each source reads per requested item: the filter and diversity stages shorten the list. */
    static final int OVERFETCH = 5;
    /** The most any one source reads per page. */
    static final int SOURCE_READ_MAX = 200;
    /** Followees read for the friends-of-follows walk. */
    static final int FOLLOWEE_SCAN = 120;
    /** Followees whose follows are walked. Bounded: the second-degree graph grows multiplicatively. */
    static final int FOLLOWEE_FANOUT = 40;
    /** Follows read per walked followee. */
    static final int SECOND_DEGREE_PER_FOLLOWEE = 50;
    /** Second-degree authors a page asks about, the most-followed-by-your-follows first. */
    static final int SECOND_DEGREE_AUTHORS = 200;
    /** Followed hashtags read. */
    static final int FOLLOWED_TAG_LIMIT = 200;
    /** How far back the viewer's own reactions and comments count as interest. */
    static final int ENGAGEMENT_WINDOW_DAYS = 30;
    /** Reacted and commented posts read, each. */
    static final int ENGAGEMENT_SCAN = 100;
    /** Engagement-derived tags kept, most frequent first. */
    static final int ENGAGED_TAG_LIMIT = 50;
    /** Communities read for the community source. */
    static final int MEMBERSHIP_LIMIT = 100;
    /** Dismissals read back for suppression. */
    static final int DISMISSAL_SCAN = 500;
    /**
     * The most of a page one source may fill before the others get a turn. Backfilled when the others run out, so
     * it shapes the mix without ever shortening a page.
     */
    static final double MAX_SOURCE_SHARE = 0.6;
    /** Weighted engagement above which a global candidate is labelled trending rather than a fallback. */
    static final double TRENDING_ENGAGEMENT = 25;

    private final PostCandidates posts;
    private final SocialGraph socialGraph;
    private final CommunityAccess communities;
    private final HashtagFollows hashtagFollows;
    private final ReactedPosts reactedPosts;
    private final CommentedPosts commentedPosts;
    private final FeedNegativeSignals negativeSignals;
    private final ImpressionRepository impressions;
    private final ContentSafety contentSafety;
    private final ReachLimits reachLimits;
    private final ObjectProvider<MutedKeywordFilter> mutedKeywords;
    private final PrivacyDecisionService privacy;
    private final TelemetryConsent consent;
    private final ObjectProvider<ContentLanguagePreferences> languages;
    private final PostRecommendationProperties properties;
    private final Clock clock;

    public PostCandidateGenerator(PostCandidates posts,
                                  SocialGraph socialGraph,
                                  CommunityAccess communities,
                                  HashtagFollows hashtagFollows,
                                  ReactedPosts reactedPosts,
                                  CommentedPosts commentedPosts,
                                  FeedNegativeSignals negativeSignals,
                                  ImpressionRepository impressions,
                                  ContentSafety contentSafety,
                                  ReachLimits reachLimits,
                                  ObjectProvider<MutedKeywordFilter> mutedKeywords,
                                  PrivacyDecisionService privacy,
                                  TelemetryConsent consent,
                                  ObjectProvider<ContentLanguagePreferences> languages,
                                  PostRecommendationProperties properties,
                                  Clock clock) {
        this.posts = posts;
        this.socialGraph = socialGraph;
        this.communities = communities;
        this.hashtagFollows = hashtagFollows;
        this.reactedPosts = reactedPosts;
        this.commentedPosts = commentedPosts;
        this.negativeSignals = negativeSignals;
        this.impressions = impressions;
        this.contentSafety = contentSafety;
        this.reachLimits = reachLimits;
        this.mutedKeywords = mutedKeywords;
        this.privacy = privacy;
        this.consent = consent;
        this.languages = languages;
        this.properties = properties == null ? PostRecommendationProperties.defaults() : properties;
        this.clock = clock;
    }

    /** Whether Discover should use this pipeline ({@code nexora.recommendations.posts.enabled}). */
    public boolean enabled() {
        return properties.enabled();
    }

    /**
     * One page of recommended posts.
     *
     * <p>Throws when a read it depends on fails; the Discover caller catches that and serves its own window. The
     * two soft inputs — keyword mutes and content languages — degrade instead, as they do on every feed.
     *
     * @param before the cursor: candidates posted strictly before it. Null for the first page
     */
    public Result page(NexoraPrincipal viewer, Instant before, int limit) {
        UUID viewerId = viewer.userId();
        int size = Math.max(1, Math.min(limit, PAGE_MAX));
        Instant now = clock.instant();
        Instant upper = before == null || before.isAfter(now) ? now : before;
        Instant since = now.minus(properties.lookback());
        boolean personalised = personalisationPermitted(viewer);
        if (!upper.isAfter(since)) {
            return new Result(List.of(), null, personalised);
        }

        // ---------------------------------------------------------------- 1. candidate generation + retrieval
        int perSource = Math.min(size * OVERFETCH, SOURCE_READ_MAX);
        List<Read> reads = new ArrayList<>(4);
        reads.add(new Read(Source.GLOBAL, posts.discoverPosts(upper, since, perSource), perSource));

        Map<UUID, Integer> followedBy = Map.of();
        Set<String> interestTags = Set.of();
        if (personalised) {
            followedBy = secondDegreeAuthors(viewerId);
            if (!followedBy.isEmpty()) {
                reads.add(new Read(Source.FOLLOWED_BY_FOLLOWING,
                        posts.publicPostsByAuthors(followedBy.keySet(), upper, since, perSource), perSource));
            }
            interestTags = interestTags(viewerId, now);
            if (!interestTags.isEmpty()) {
                reads.add(new Read(Source.INTEREST,
                        posts.publicPostsWithHashtags(interestTags, upper, since, perSource), perSource));
            }
            List<UUID> memberships = communities.membershipsOf(viewerId, MEMBERSHIP_LIMIT);
            if (!memberships.isEmpty()) {
                reads.add(new Read(Source.COMMUNITY,
                        posts.publicCommunityPosts(memberships, upper, since, perSource), perSource));
            }
        }

        Instant edge = null;
        for (Read read : reads) {
            if (!read.rows().isEmpty() && read.rows().size() >= read.limit()) {
                Instant oldest = read.rows().get(read.rows().size() - 1).createdAt();
                if (edge == null || oldest.isAfter(edge)) {
                    edge = oldest;
                }
            }
        }
        Map<UUID, Gathered> gathered = new LinkedHashMap<>();
        for (Read read : reads) {
            for (PostCandidates.Candidate candidate : read.rows()) {
                if (edge != null && candidate.createdAt().isBefore(edge)) {
                    continue;
                }
                gathered.computeIfAbsent(candidate.postId(), id -> new Gathered(candidate))
                        .sources.add(read.source());
            }
        }
        if (gathered.isEmpty()) {
            return new Result(List.of(), edge, personalised);
        }

        // ---------------------------------------------------------------- 2. policy and safety filtering
        Set<UUID> authorIds = new LinkedHashSet<>();
        gathered.values().forEach(entry -> authorIds.add(entry.candidate.authorId()));
        Set<UUID> excludedAuthors = excludedAuthors(viewerId, authorIds);
        Set<UUID> excludedPosts = new HashSet<>(negativeSignals.hiddenPostIds(viewerId));
        excludedPosts.addAll(impressions.findDismissed(viewerId, RecommendationDomain.POSTS.name(),
                Limit.of(DISMISSAL_SCAN)));
        gathered.values().removeIf(entry -> excludedAuthors.contains(entry.candidate.authorId())
                || excludedPosts.contains(entry.candidate.postId()));
        if (gathered.isEmpty()) {
            return new Result(List.of(), edge, personalised);
        }

        List<UUID> ids = List.copyOf(gathered.keySet());
        Map<UUID, ContentSafety.Label> labels = contentSafety.labelsFor(ContentSafety.ContentType.POST, ids);
        Set<UUID> limited = reachLimits.limitedAmong(ContentSafety.ContentType.POST, ids);
        SafetyPolicy policy = safetyPolicy(viewer);
        gathered.values().removeIf(entry -> limited.contains(entry.candidate.postId())
                || !policy.admits(labels.get(entry.candidate.postId())));
        if (gathered.isEmpty()) {
            return new Result(List.of(), edge, personalised);
        }

        // ---------------------------------------------------------------- 3. ranking
        Map<UUID, Set<String>> postTags = interestTags.isEmpty()
                ? Map.of()
                : posts.hashtagsOf(gathered.keySet());
        Set<String> reading = readingLanguagesOf(viewerId);
        List<Pick> ranked = new ArrayList<>(gathered.size());
        for (Gathered entry : gathered.values()) {
            PostCandidates.Candidate candidate = entry.candidate;
            int followers = followedBy.getOrDefault(candidate.authorId(), 0);
            Set<String> tags = postTags.getOrDefault(candidate.postId(), Set.of());
            double interest = PostRecommendationRanker.interestOverlap(tags, interestTags);
            boolean readsLanguage = readsLanguage(candidate.language(), reading);
            double score = PostRecommendationRanker.score(candidate.reactionCount(), candidate.commentCount(),
                    candidate.shareCount(), candidate.createdAt(), now,
                    PostRecommendationRanker.sourceBoost(entry.sources, followers), interest, readsLanguage);
            Source primary = PostRecommendationRanker.strongest(entry.sources);
            ranked.add(new Pick(candidate.postId(), candidate.authorId(), candidate.createdAt(), score,
                    primary, reasonCode(primary, candidate),
                    reasonDetail(primary, followers, tags, interestTags)));
        }
        ranked.sort(Pick.ORDER);

        // Keyword mutes over the head of the ranking: one call, bounded by the port, before diversity so a muted post
        // cannot take an author's or a source's slot.
        ranked = withoutMutedKeywords(viewerId, ranked);

        // ---------------------------------------------------------------- 4. diversity
        List<Pick> page = diversify(ranked, size, properties.maxPerAuthor(),
                personalised ? MAX_SOURCE_SHARE : 1.0);
        return new Result(page, edge, personalised);
    }

    // ------------------------------------------------------------------ generation helpers

    /**
     * Authors followed by the viewer's follows, with how many of those follows follow each. Only follows whose
     * following list the viewer may see are walked; the viewer, and everybody they already follow, is left out.
     */
    private Map<UUID, Integer> secondDegreeAuthors(UUID viewerId) {
        List<UUID> followees = socialGraph.activeFolloweeIdsByReach(viewerId, FOLLOWEE_SCAN);
        if (followees.isEmpty()) {
            return Map.of();
        }
        Set<UUID> alreadyFollowed = new HashSet<>(followees);
        Map<UUID, PrivacySettings> settings = privacy.settingsOf(followees);
        Map<UUID, Integer> counts = new HashMap<>();
        int walked = 0;
        for (UUID followee : followees) {
            if (walked >= FOLLOWEE_FANOUT) {
                break;
            }
            PrivacySettings theirs = settings.get(followee);
            if (theirs == null || !followingListVisibleToFollower(theirs)) {
                continue;
            }
            walked++;
            for (UUID author : socialGraph.activeFolloweeIdsByReach(followee, SECOND_DEGREE_PER_FOLLOWEE)) {
                if (!author.equals(viewerId) && !alreadyFollowed.contains(author)) {
                    counts.merge(author, 1, Integer::sum);
                }
            }
        }
        if (counts.size() <= SECOND_DEGREE_AUTHORS) {
            return counts;
        }
        Map<UUID, Integer> top = new LinkedHashMap<>();
        counts.entrySet().stream()
                .sorted((a, b) -> a.getValue().equals(b.getValue())
                        ? a.getKey().compareTo(b.getKey())
                        : Integer.compare(b.getValue(), a.getValue()))
                .limit(SECOND_DEGREE_AUTHORS)
                .forEach(entry -> top.put(entry.getKey(), entry.getValue()));
        return top;
    }

    /** The viewer follows this account, so a list visible to everyone or to followers is visible to them. */
    static boolean followingListVisibleToFollower(PrivacySettings settings) {
        PrivacyLevel level = settings.level(PrivacySetting.FOLLOWING_LIST_VISIBILITY);
        return level == PrivacyLevel.EVERYONE || level == PrivacyLevel.FOLLOWERS;
    }

    /** Followed tags, then the tags on public posts the viewer recently reacted to or commented on. */
    private Set<String> interestTags(UUID viewerId, Instant now) {
        Set<String> tags = new LinkedHashSet<>(hashtagFollows.followedTags(viewerId, FOLLOWED_TAG_LIMIT));
        Instant engagedSince = now.minus(Duration.ofDays(ENGAGEMENT_WINDOW_DAYS));
        Set<UUID> engaged = new LinkedHashSet<>(
                reactedPosts.recentlyReactedPostIds(viewerId, engagedSince, ENGAGEMENT_SCAN));
        engaged.addAll(commentedPosts.recentlyCommentedPostIds(viewerId, engagedSince, ENGAGEMENT_SCAN));
        if (!engaged.isEmpty()) {
            Map<String, Integer> frequency = new HashMap<>();
            posts.publicHashtagsOf(engaged).values()
                    .forEach(postTags -> postTags.forEach(tag -> frequency.merge(tag, 1, Integer::sum)));
            frequency.entrySet().stream()
                    .sorted((a, b) -> a.getValue().equals(b.getValue())
                            ? a.getKey().compareTo(b.getKey())
                            : Integer.compare(b.getValue(), a.getValue()))
                    .limit(ENGAGED_TAG_LIMIT)
                    .forEach(entry -> tags.add(entry.getKey()));
        }
        return Set.copyOf(tags);
    }

    // ------------------------------------------------------------------ filtering helpers

    /** Authors no candidate may come from, over the live graph and the viewer's own feed signals. */
    private Set<UUID> excludedAuthors(UUID viewerId, Set<UUID> authorIds) {
        Set<UUID> out = new HashSet<>();
        out.add(viewerId);
        Map<UUID, Relationship> relationships = socialGraph.relationships(viewerId, authorIds);
        relationships.forEach((authorId, relationship) -> {
            if (relationship != null && (relationship.self() || relationship.viewerFollowsTarget()
                    || relationship.friends() || relationship.blocked() || relationship.viewerMutedTarget()
                    || relationship.targetRestrictsViewer())) {
                out.add(authorId);
            }
        });
        out.addAll(socialGraph.blockedAmong(viewerId, authorIds));
        out.addAll(socialGraph.restrictedByOwnerAmong(viewerId, authorIds));
        out.addAll(negativeSignals.hiddenAuthorIds(viewerId));
        out.addAll(negativeSignals.notInterestedAuthorsAmong(viewerId, authorIds));
        return out;
    }

    /**
     * Which moderation labels this viewer's settings admit on a surface that is pure reach.
     *
     * <p>Strict — no labelled post at all, as Discover always was — for a minor (by the session's age band or the
     * settings' minor defaults, including the fail-closed settings of an unreadable account) and for anybody with
     * {@code privacy.data.sensitive_content_filter} on, which is the default. An adult who turned the filter off may
     * be recommended a post with a warning or an adults-only label; never one that is removed, under review or
     * withheld in their country. The settings read failing is strict.
     */
    SafetyPolicy safetyPolicy(NexoraPrincipal viewer) {
        NexoraPrincipal.AgeBand band = viewer.ageBand();
        if (band == null || band.isMinor()) {
            return new SafetyPolicy(true, viewer.countryCode());
        }
        try {
            PrivacySettings settings = privacy.settingsOf(viewer.userId());
            boolean strict = settings == null || settings.minor()
                    || settings.flag(PrivacySetting.SENSITIVE_CONTENT_FILTER);
            return new SafetyPolicy(strict, viewer.countryCode());
        } catch (RuntimeException e) {
            log.warn("Could not read the sensitive-content setting for recommended posts; filtering strictly: {}",
                    e.toString());
            return new SafetyPolicy(true, viewer.countryCode());
        }
    }

    /** @param strict no label of any kind is admitted */
    record SafetyPolicy(boolean strict, String viewerCountry) {
        boolean admits(ContentSafety.Label label) {
            if (label == null) {
                return true;
            }
            if (strict || label.hidesContent()) {
                return false;
            }
            return !label.withheldIn(viewerCountry);
        }
    }

    /**
     * Whether the viewer's own signals may shape their page. {@link TelemetryConsent} is the one answer (it never
     * throws, and refuses on anything it cannot read); a minor is refused here as well, before asking.
     */
    boolean personalisationPermitted(NexoraPrincipal viewer) {
        NexoraPrincipal.AgeBand band = viewer.ageBand();
        if (!ConsentPurpose.PERSONALISATION.availableTo(band)) {
            return false;
        }
        try {
            TelemetryConsent.Verdict verdict = consent.verify(viewer.userId(), ConsentPurpose.PERSONALISATION);
            return verdict != null && verdict.permitted();
        } catch (RuntimeException e) {
            log.warn("Personalisation consent unreadable for recommended posts; serving non-personalised: {}",
                    e.toString());
            return false;
        }
    }

    /** Keyword mutes over the first {@link MutedKeywordFilter#MAX_POSTS_PER_CALL} ids. Fails open, as on every feed. */
    private List<Pick> withoutMutedKeywords(UUID viewerId, List<Pick> ranked) {
        List<Pick> head = ranked.size() > MutedKeywordFilter.MAX_POSTS_PER_CALL
                ? ranked.subList(0, MutedKeywordFilter.MAX_POSTS_PER_CALL)
                : ranked;
        MutedKeywordFilter filter = mutedKeywords == null ? null : mutedKeywords.getIfAvailable();
        if (filter == null || head.isEmpty()) {
            return List.copyOf(head);
        }
        Set<UUID> muted;
        try {
            muted = filter.mutedAmong(viewerId, head.stream().map(Pick::postId).toList());
        } catch (RuntimeException e) {
            log.warn("Keyword mutes unavailable for recommended posts; serving them unfiltered: {}", e.toString());
            return List.copyOf(head);
        }
        return head.stream().filter(pick -> !muted.contains(pick.postId())).toList();
    }

    // ------------------------------------------------------------------ ranking helpers

    private Set<String> readingLanguagesOf(UUID viewerId) {
        ContentLanguagePreferences source = languages == null ? null : languages.getIfAvailable();
        if (source == null) {
            return Set.of();
        }
        try {
            return Set.copyOf(source.of(viewerId).contentLanguages());
        } catch (RuntimeException e) {
            log.warn("Could not read content languages for recommended posts; ranking without them: {}",
                    e.toString());
            return Set.of();
        }
    }

    static boolean readsLanguage(String postLanguage, Set<String> viewerLanguages) {
        if (viewerLanguages == null || viewerLanguages.isEmpty()) {
            return false;
        }
        String primary = ContentLanguages.primarySubtag(postLanguage);
        return primary != null && viewerLanguages.contains(primary);
    }

    private static String reasonCode(Source primary, PostCandidates.Candidate candidate) {
        return switch (primary) {
            case FOLLOWED_BY_FOLLOWING -> RecommendationView.FOLLOWED_BY_FOLLOWING;
            case INTEREST -> RecommendationView.MATCHES_INTEREST;
            case COMMUNITY -> RecommendationView.IN_YOUR_COMMUNITY;
            case GLOBAL -> PostRecommendationRanker.engagement(candidate.reactionCount(), candidate.commentCount(),
                    candidate.shareCount()) >= TRENDING_ENGAGEMENT
                    ? RecommendationView.TRENDING_NOW
                    : RecommendationView.FALLBACK_POPULAR;
        };
    }

    private static Integer reasonDetail(Source primary, int followers, Set<String> tags, Set<String> interestTags) {
        return switch (primary) {
            case FOLLOWED_BY_FOLLOWING -> followers > 0 ? followers : null;
            case INTEREST -> {
                int matched = (int) tags.stream().filter(interestTags::contains).count();
                yield matched > 0 ? matched : null;
            }
            default -> null;
        };
    }

    // ------------------------------------------------------------------ diversity

    /**
     * At most {@code maxPerAuthor} posts per author, and — in a first pass — at most {@code maxSourceShare} of the
     * page from any one source; a second pass backfills from whatever is left, still under the author cap, so the
     * mix rule shapes a page without shortening it. The page keeps ranking order.
     */
    static List<Pick> diversify(List<Pick> ranked, int size, int maxPerAuthor, double maxSourceShare) {
        int sourceCap = maxSourceShare >= 1.0 ? size : Math.max(1, (int) Math.ceil(size * maxSourceShare));
        Map<UUID, Integer> perAuthor = new HashMap<>();
        Map<Source, Integer> perSource = new EnumMap<>(Source.class);
        Set<Integer> taken = new LinkedHashSet<>();
        for (int i = 0; i < ranked.size() && taken.size() < size; i++) {
            Pick pick = ranked.get(i);
            if (perAuthor.getOrDefault(pick.authorId(), 0) >= maxPerAuthor
                    || perSource.getOrDefault(pick.source(), 0) >= sourceCap) {
                continue;
            }
            perAuthor.merge(pick.authorId(), 1, Integer::sum);
            perSource.merge(pick.source(), 1, Integer::sum);
            taken.add(i);
        }
        for (int i = 0; i < ranked.size() && taken.size() < size; i++) {
            Pick pick = ranked.get(i);
            if (taken.contains(i) || perAuthor.getOrDefault(pick.authorId(), 0) >= maxPerAuthor) {
                continue;
            }
            perAuthor.merge(pick.authorId(), 1, Integer::sum);
            taken.add(i);
        }
        return taken.stream().sorted().map(ranked::get).toList();
    }

    // ------------------------------------------------------------------ types

    private record Read(Source source, List<PostCandidates.Candidate> rows, int limit) {
    }

    /** One candidate and every source that produced it. */
    private static final class Gathered {
        private final PostCandidates.Candidate candidate;
        private final Set<Source> sources = EnumSet.noneOf(Source.class);

        private Gathered(PostCandidates.Candidate candidate) {
            this.candidate = candidate;
        }
    }

    /**
     * One recommended post, with the reason a client may render.
     *
     * @param source the strongest source that produced it
     */
    public record Pick(UUID postId, UUID authorId, Instant createdAt, double score, Source source,
                       String reasonCode, Integer reasonDetail) {

        /** Score first; newest, then id, as the deterministic tie-break so two requests order equal scores alike. */
        static final java.util.Comparator<Pick> ORDER = (a, b) -> {
            int byScore = Double.compare(b.score(), a.score());
            if (byScore != 0) {
                return byScore;
            }
            int byTime = b.createdAt().compareTo(a.createdAt());
            return byTime != 0 ? byTime : b.postId().compareTo(a.postId());
        };
    }

    /**
     * @param picks        the page, best first
     * @param nextCursor   pass as {@code before} for the next page; null when the window is exhausted
     * @param personalised whether the viewer's own signals shaped it
     */
    public record Result(List<Pick> picks, Instant nextCursor, boolean personalised) {
        public Result {
            picks = List.copyOf(picks);
        }

        /** The post ids, in order. */
        public List<UUID> postIds() {
            return picks.stream().map(Pick::postId).toList();
        }
    }
}
