package com.nexora.recommendations.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.recommendations.api.RecommendationDomain;
import com.nexora.recommendations.api.RecommendationView;
import com.nexora.recommendations.infrastructure.CandidateRepository;
import com.nexora.recommendations.infrastructure.ImpressionRepository;
import com.nexora.shortvideo.api.ShortVideoAccess;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The recommendation pipeline: generate, filter, rank, diversify, record.
 *
 * <h2>The five stages, and why the order is the contract</h2>
 * <ol>
 *   <li><b>Candidate generation</b> — per domain, cached for {@link RecommendationDomain#cacheTtl()}. The
 *       expensive stage, and the reason it is cached rather than computed per request.</li>
 *   <li><b>Safety and privacy filtering</b> — re-applied at <em>read</em> time against the live graph, not only at
 *       generation time. This is the stage that must not be skippable: a cached candidate outlives the request that
 *       produced it, so somebody blocked five minutes ago is still in the cache and must not be shown.</li>
 *   <li><b>Ranking</b> — the score the generator produced. Heuristic, and the module says so rather than implying a
 *       model.</li>
 *   <li><b>Diversity</b> — at most {@link RecommendationDomain#maxPerOwner()} entries per owner, so a single
 *       prolific author cannot fill a list.</li>
 *   <li><b>Impression recording</b> — so accept and dismiss rates are measurable, per brief §47.</li>
 * </ol>
 *
 * <h2>There is no model, and nothing here claims one</h2>
 * Every score is a weighted sum of graph facts. {@code recommendations_feature} exists in the schema and is
 * deliberately unwritten: a feature store with no model reading it is a table that looks like machine learning and
 * is not. Brief §48 says heuristic first; this is what honouring that looks like, and the honest statement is on the
 * endpoint as well as here.
 */
@Service
public class RecommendationService {

    private static final Logger log = LoggerFactory.getLogger(RecommendationService.class);

    /** Entries returned in one request, whatever the caller asks for. */
    private static final int PAGE_MAX = 30;

    /** Candidates generated per domain per cycle. Larger than a page, because the read stage filters. */
    private static final int GENERATE_TARGET = 90;

    /** Dismissals read back for suppression. A size bound rather than a recency one — see the repository. */
    private static final int DISMISSAL_SCAN = 500;

    /** How long a shown-but-ignored candidate is held back before it may reappear. */
    private static final Duration RECENTLY_SHOWN_WINDOW = Duration.ofDays(3);

    /** Recently-shown candidates read back. */
    private static final int RECENT_SCAN = 200;

    private final AccountDirectory accounts;
    private final CandidateRepository candidates;
    private final ImpressionRepository impressions;
    private final PeopleCandidateGenerator people;
    private final CommunityCandidateGenerator communityGenerator;
    private final ShortVideoAccess shortVideos;
    private final PrivacyDecisionService privacy;
    private final com.nexora.socialgraph.api.SocialGraph socialGraph;
    private final java.time.Clock clock;
    /** Reach-limited short videos are never recommended: a recommendation is reach and nothing else. */
    private final com.nexora.moderation.api.ReachLimits reachLimits;
    /** The interest vocabulary and the viewer's chosen topics, for TOPICS. */
    private final com.nexora.profiles.api.InterestProfile interests;
    /** Followed hashtags, the strongest signal for which topic to suggest next. */
    private final com.nexora.posts.api.HashtagFollows hashtagFollows;
    /** The POSTS pipeline. Computed per page rather than cached — see {@link #posts}. */
    private final PostCandidateGenerator postGenerator;
    /** Where a POSTS dismissal lands as well: feed's "not interested", so Discover honours it too. */
    private final com.nexora.feed.api.FeedNegativeSignals feedSignals;

    public RecommendationService(AccountDirectory accounts,
                                 CandidateRepository candidates,
                                 ImpressionRepository impressions,
                                 PeopleCandidateGenerator people,
                                 CommunityCandidateGenerator communityGenerator,
                                 ShortVideoAccess shortVideos,
                                 PrivacyDecisionService privacy,
                                 com.nexora.socialgraph.api.SocialGraph socialGraph,
                                 java.time.Clock clock,
                                 com.nexora.moderation.api.ReachLimits reachLimits,
                                 com.nexora.profiles.api.InterestProfile interests,
                                 com.nexora.posts.api.HashtagFollows hashtagFollows,
                                 PostCandidateGenerator postGenerator,
                                 com.nexora.feed.api.FeedNegativeSignals feedSignals) {
        this.accounts = accounts;
        this.postGenerator = postGenerator;
        this.feedSignals = feedSignals;
        this.reachLimits = reachLimits;
        this.interests = interests;
        this.hashtagFollows = hashtagFollows;
        this.candidates = candidates;
        this.impressions = impressions;
        this.people = people;
        this.communityGenerator = communityGenerator;
        this.shortVideos = shortVideos;
        this.privacy = privacy;
        this.socialGraph = socialGraph;
        this.clock = clock;
    }

    /**
     * Recommendations for one domain, generating the set if the cache is cold or stale.
     *
     * <p>Generation happens inline on a cache miss rather than being left to a worker. That is a deliberate choice
     * with a visible cost — the first Discover load after a cache expiry is slower — and the alternative is worse: a
     * worker-only model means a new account sees an empty Discover page until the next cycle, which is precisely the
     * account that needs suggestions most.
     */
    @Transactional
    public List<RecommendationView> forDomain(NexoraPrincipal viewer, RecommendationDomain domain,
                                              Integer limit) {
        UUID viewerId = viewer.userId();
        int size = Math.min(limit == null || limit <= 0 ? 10 : limit, PAGE_MAX);
        Instant now = clock.instant();

        if (domain == RecommendationDomain.TOPICS) {
            // Computed directly rather than through the candidate cache: the vocabulary is thirty-odd rows and the
            // inputs are the viewer's own choices, so there is nothing expensive to cache and a cached set would
            // keep suggesting a topic for up to a week after the viewer chose it.
            return topics(viewerId, size);
        }
        if (domain == RecommendationDomain.POSTS) {
            // Its own pipeline, paged by a time cursor like a feed; this is its first page.
            return posts(viewer, null, size).items();
        }

        if (candidates.countLive(viewerId, domain.name(), now) == 0) {
            generate(viewerId, domain, now);
        }

        // Over-read, because the filter and diversity stages both shorten the list. Three times the page is enough
        // headroom for a viewer with a large block list without becoming an unbounded read.
        List<CandidateEntity> live = candidates.findLive(viewerId, domain.name(), now,
                Limit.of(size * 3));
        if (live.isEmpty()) {
            return List.of();
        }

        // Generation's bounded suppression history is an optimisation. Check every returned candidate
        // against current durable dismissals, including a cache generated concurrently with feedback.
        Set<UUID> dismissed = dismissedAmong(viewerId, domain,
                live.stream().map(CandidateEntity::getCandidateId).toList());
        List<CandidateEntity> permitted = filter(viewer, domain, live.stream()
                .filter(candidate -> !dismissed.contains(candidate.getCandidateId())).toList());
        com.nexora.moderation.api.ContentSafety.ContentType limitType = reachLimitTypeFor(domain);
        if (limitType != null && !permitted.isEmpty()) {
            // Checked live as well as at generation, because a cached set outlives the moment a moderator limits
            // one of its items — and serving it after that is exactly the amplification the limit forbids. A
            // reach-limited profile is not suggested as a person or creator, a reach-limited community is not
            // suggested to join, and a reach-limited short video is not recommended.
            Set<UUID> limited = reachLimits.limitedAmong(limitType,
                    permitted.stream().map(CandidateEntity::getCandidateId).toList());
            if (!limited.isEmpty()) {
                permitted = permitted.stream()
                        .filter(candidate -> !limited.contains(candidate.getCandidateId()))
                        .toList();
            }
        }
        List<CandidateEntity> diversified = diversify(domain, permitted, size);

        record(viewerId, domain, diversified, now);

        List<RecommendationView> out = new ArrayList<>(diversified.size());
        for (CandidateEntity candidate : diversified) {
            out.add(new RecommendationView(candidate.getCandidateId(), domain, candidate.getScore(),
                    candidate.getReasonCode(), null));
        }
        return List.copyOf(out);
    }

    /**
     * One page of recommended posts ({@code GET /recommendations/posts}).
     *
     * <h2>Paged, not cached</h2>
     * Unlike the account and community domains, a POSTS set is not stored in {@code recommendations_candidate}: posts
     * are fresh by nature, a cached set would page badly against new arrivals, and every page is a bounded window of
     * reads ({@link PostCandidateGenerator}). The cursor is an instant — the same {@code before} Discover uses — so
     * a client can move between this route and {@code GET /feed/discover} without translating cursors.
     *
     * <p>Impressions are recorded for what this route returns, so the POSTS accept and dismiss rates in
     * {@link #quality} have a denominator. Discover pages record none here: the feed's own seen markers cover them.
     */
    @Transactional
    public PostPage posts(NexoraPrincipal viewer, java.time.Instant before, Integer limit) {
        int size = Math.min(limit == null || limit <= 0 ? 10 : limit, PAGE_MAX);
        PostCandidateGenerator.Result result = postGenerator.page(viewer, before, size);
        List<RecommendationView> items = new ArrayList<>(result.picks().size());
        List<ImpressionEntity> shown = new ArrayList<>(result.picks().size());
        Instant now = clock.instant();
        Set<UUID> dismissed = dismissedAmong(viewer.userId(), RecommendationDomain.POSTS,
                result.picks().stream().map(PostCandidateGenerator.Pick::postId).toList());
        for (PostCandidateGenerator.Pick pick : result.picks()) {
            if (dismissed.contains(pick.postId())) {
                continue;
            }
            int position = items.size();
            items.add(new RecommendationView(pick.postId(), RecommendationDomain.POSTS, pick.score(),
                    pick.reasonCode(), pick.reasonDetail()));
            shown.add(ImpressionEntity.of(Uuid7.generate(), viewer.userId(), RecommendationDomain.POSTS,
                    pick.postId(), position, ImpressionEntity.Outcome.SHOWN, now));
        }
        if (!shown.isEmpty()) {
            impressions.saveAll(shown);
        }
        return new PostPage(List.copyOf(items), result.nextCursor(), result.personalised());
    }

    /**
     * @param items        post ids with their reasons, best first. Hydrate through the posts routes; an id the
     *                     viewer may not see is simply absent there
     * @param nextCursor   pass as {@code before} for the next page; null when the window is exhausted
     * @param personalised false when the viewer's personalisation setting (or age) limits the page to global
     *                     candidates — so a client can say so rather than imply tailoring
     */
    public record PostPage(List<RecommendationView> items, java.time.Instant nextCursor, boolean personalised) {
    }

    // ------------------------------------------------------------------ stage 1: generate

    /**
     * Builds and stores a candidate set.
     *
     * <p>Replaces the domain's whole set rather than merging — see {@code CandidateRepository#deleteForDomain}.
     * Suppressions are read first so a dismissed candidate never enters the set, which is what makes "not
     * interested" survive a cache refresh.
     */
    private void generate(UUID viewerId, RecommendationDomain domain, Instant now) {
        Set<UUID> suppressed = new LinkedHashSet<>();
        // Dismissals from sibling domains count too — see dismiss().
        for (RecommendationDomain sibling : siblingsOf(domain)) {
            suppressed.addAll(impressions.findDismissed(viewerId, sibling.name(),
                    Limit.of(DISMISSAL_SCAN)));
        }
        suppressed.addAll(impressions.findRecentlyShown(viewerId, domain.name(),
                now.minus(RECENTLY_SHOWN_WINDOW), Limit.of(RECENT_SCAN)));

        List<PeopleCandidateGenerator.Scored> scored = switch (domain) {
            case PEOPLE, CREATORS -> people.generate(viewerId, suppressed, GENERATE_TARGET);
            case COMMUNITIES -> communityGenerator.generate(viewerId, suppressed, GENERATE_TARGET);
            case SHORT_VIDEOS -> shortVideoCandidates(viewerId, suppressed, GENERATE_TARGET, now);
            // Neither is cached: POSTS is paged per request by PostCandidateGenerator (see posts()), and TOPICS is
            // computed directly (see topics()). forDomain never reaches generate() for either.
            case POSTS, TOPICS -> List.of();
        };

        candidates.deleteForDomain(viewerId, domain.name());
        if (scored.isEmpty()) {
            log.debug("No {} candidates for {}", domain, viewerId);
            return;
        }

        CandidateEntity.CandidateType type = typeFor(domain);
        List<CandidateEntity> rows = new ArrayList<>(scored.size());
        for (PeopleCandidateGenerator.Scored candidate : scored) {
            rows.add(CandidateEntity.of(Uuid7.generate(), viewerId, domain, type,
                    candidate.candidateId(), candidate.score(), candidate.reasonCode(), now));
        }
        candidates.saveAll(rows);
        log.debug("Generated {} {} candidate(s) for {}", rows.size(), domain, viewerId);
    }

    /**
     * Short-video candidates: recent public videos from accounts the viewer does not already follow.
     *
     * <p>Ordered by the view count the catalogue already holds rather than by anything personalised, and the reason
     * code says {@code TRENDING_NOW} only for videos above a threshold — below it the code is
     * {@code FALLBACK_POPULAR}, so a client can tell a real signal from filling the list.
     */
    private List<PeopleCandidateGenerator.Scored> shortVideoCandidates(UUID viewerId,
                                                                        Set<UUID> suppressed,
                                                                        int limit, Instant now) {
        Set<UUID> excludeAuthors = new LinkedHashSet<>(
                socialGraph.activeFolloweeIdsByReach(viewerId, 300));
        excludeAuthors.add(viewerId);

        List<ShortVideoAccess.Candidate> raw = shortVideos.recentPublicCandidates(
                now.minus(Duration.ofDays(7)), excludeAuthors, limit * 2);
        if (raw.isEmpty()) {
            return List.of();
        }

        // Blocks resolved in one batch over the authors, not per video. Applied here as well as at read time
        // because a cached candidate outlives its request.
        Set<UUID> blockedAuthors = socialGraph.blockedAmong(viewerId,
                raw.stream().map(ShortVideoAccess.Candidate::authorId).toList());
        Set<UUID> reachLimited = reachLimits.limitedAmong(
                com.nexora.moderation.api.ContentSafety.ContentType.SHORT_VIDEO,
                raw.stream().map(ShortVideoAccess.Candidate::itemId).toList());

        List<PeopleCandidateGenerator.Scored> out = new ArrayList<>(limit);
        for (ShortVideoAccess.Candidate candidate : raw) {
            if (out.size() >= limit) {
                break;
            }
            if (suppressed.contains(candidate.itemId())
                    || blockedAuthors.contains(candidate.authorId())
                    || reachLimited.contains(candidate.itemId())) {
                continue;
            }
            // Recency and popularity together: a video posted an hour ago with fifty views is a better candidate
            // than one posted six days ago with two hundred. The half-life is a day, which is the timescale this
            // format actually operates on.
            double ageHours = Math.max(0,
                    Duration.between(candidate.createdAt(), now).toMinutes() / 60.0);
            double freshness = Math.pow(0.5, ageHours / 24.0);
            double score = Math.log1p(candidate.viewCount()) * (0.5 + freshness);
            out.add(new PeopleCandidateGenerator.Scored(candidate.itemId(), score,
                    candidate.viewCount() >= 100
                            ? RecommendationView.TRENDING_NOW
                            : RecommendationView.FALLBACK_POPULAR,
                    null));
        }
        return List.copyOf(out);
    }

    /**
     * Interest topics worth suggesting to this viewer.
     *
     * <p>Every active topic the viewer has not chosen and has not dismissed, ordered by how many of the hashtags
     * the topic covers the viewer already follows — somebody following {@code #ipl} and {@code #t20} is plainly
     * interested in cricket and has not said so — then by the vocabulary's own curated order. The reason code
     * tells the two apart: {@code MATCHES_INTEREST} with the number of matching followed tags as its detail, or
     * {@code FALLBACK_POPULAR} for the curated order, so a client can say "because you follow #ipl" only when that
     * is true.
     *
     * <p>Three reads whatever the vocabulary size: the vocabulary with its tag mapping, the viewer's chosen keys,
     * and which of the vocabulary's tags the viewer follows.
     */
    private List<RecommendationView> topics(UUID viewerId, int size) {
        List<com.nexora.profiles.api.InterestProfile.Topic> vocabulary = interests.vocabulary();
        Set<String> chosen = interests.chosenTopicKeys(viewerId);
        Set<UUID> dismissed = dismissedAmong(viewerId, RecommendationDomain.TOPICS,
                vocabulary.stream().map(com.nexora.profiles.api.InterestProfile.Topic::id).toList());

        Set<String> allTags = new LinkedHashSet<>();
        vocabulary.forEach(topic -> allTags.addAll(topic.hashtags()));
        Set<String> followed = hashtagFollows.followedAmong(viewerId, allTags);

        record Suggestion(com.nexora.profiles.api.InterestProfile.Topic topic, int matches) {
        }
        List<Suggestion> suggestions = new ArrayList<>();
        for (com.nexora.profiles.api.InterestProfile.Topic topic : vocabulary) {
            if (chosen.contains(topic.key()) || dismissed.contains(topic.id())) {
                continue;
            }
            int matches = (int) topic.hashtags().stream().filter(followed::contains).count();
            suggestions.add(new Suggestion(topic, matches));
        }
        suggestions.sort((a, b) -> a.matches() != b.matches()
                ? Integer.compare(b.matches(), a.matches())
                : Integer.compare(a.topic().sortOrder(), b.topic().sortOrder()));

        List<RecommendationView> out = new ArrayList<>(Math.min(size, suggestions.size()));
        for (Suggestion suggestion : suggestions.subList(0, Math.min(size, suggestions.size()))) {
            boolean matched = suggestion.matches() > 0;
            // Score is the match count plus a small curated-order term, so it is monotonic with the order served.
            double score = suggestion.matches() + 1.0 / (1 + suggestion.topic().sortOrder());
            out.add(new RecommendationView(suggestion.topic().id(), RecommendationDomain.TOPICS, score,
                    matched ? RecommendationView.MATCHES_INTEREST : RecommendationView.FALLBACK_POPULAR,
                    matched ? suggestion.matches() : null));
        }
        return List.copyOf(out);
    }

    /** Which reach limits apply to a domain's candidates; null for a domain with none (topics). */
    private static com.nexora.moderation.api.ContentSafety.ContentType reachLimitTypeFor(
            RecommendationDomain domain) {
        return switch (domain) {
            case PEOPLE, CREATORS -> com.nexora.moderation.api.ContentSafety.ContentType.PROFILE;
            case COMMUNITIES -> com.nexora.moderation.api.ContentSafety.ContentType.COMMUNITY;
            case SHORT_VIDEOS -> com.nexora.moderation.api.ContentSafety.ContentType.SHORT_VIDEO;
            case POSTS -> com.nexora.moderation.api.ContentSafety.ContentType.POST;
            default -> null;
        };
    }

    private static CandidateEntity.CandidateType typeFor(RecommendationDomain domain) {
        return switch (domain) {
            case PEOPLE, CREATORS -> CandidateEntity.CandidateType.USER;
            case COMMUNITIES -> CandidateEntity.CandidateType.COMMUNITY;
            case POSTS -> CandidateEntity.CandidateType.POST;
            case SHORT_VIDEOS -> CandidateEntity.CandidateType.SHORT_VIDEO;
            case TOPICS -> CandidateEntity.CandidateType.TOPIC;
        };
    }

    // ------------------------------------------------------------------ stage 2: filter

    /**
     * Re-applies the privacy gate against the live graph.
     *
     * <p>The stage that must never be skipped. A candidate set is generated once per TTL and served many times, so
     * somebody who blocked an account or went private after generation is still in the cache — and a recommendation
     * is the one surface where a stale allow is <em>proactive</em>: it introduces, unprompted, somebody the viewer
     * specifically got away from.
     *
     * <p>For a {@code USER}-typed domain the gate is the profile gate, in one batch. For everything else there is no
     * per-candidate gate available on this port, so the author-level block exclusion done at generation time is what
     * applies — stated plainly rather than implied, because it is a weaker guarantee.
     */
    private List<CandidateEntity> filter(NexoraPrincipal viewer, RecommendationDomain domain,
                                         List<CandidateEntity> live) {
        if (live.isEmpty()) {
            return List.of();
        }
        if (domain == RecommendationDomain.COMMUNITIES) {
            Set<UUID> permitted = communityGenerator.recommendableAmong(viewer.userId(),
                    live.stream().map(CandidateEntity::getCandidateId).toList());
            return live.stream().filter(candidate -> permitted.contains(candidate.getCandidateId())).toList();
        }
        if (typeFor(domain) != CandidateEntity.CandidateType.USER) {
            return live;
        }
        List<UUID> ids = live.stream().map(CandidateEntity::getCandidateId).toList();
        Map<UUID, PrivacyDecision> decisions = privacy.canViewProfileBatch(viewer, ids);

        // The live graph, not the one at generation time. A set is cached for its TTL, so somebody the viewer has
        // since followed or befriended — often from this very surface, a moment ago — was still being suggested,
        // with a "Follow" button on an account they already follow. One batch lookup for the page.
        Map<UUID, com.nexora.socialgraph.api.Relationship> relationships =
                socialGraph.relationships(viewer.userId(), ids);
        // Pending requests grant no visibility, but this is a distribution control: do not suggest
        // following somebody whose approval the viewer is already waiting for.
        Set<UUID> pending = socialGraph.outgoingPendingFolloweeIdsAmong(viewer.userId(), ids);

        List<CandidateEntity> permitted = new ArrayList<>(live.size());
        for (CandidateEntity candidate : live) {
            PrivacyDecision decision = decisions.get(candidate.getCandidateId());
            com.nexora.socialgraph.api.Relationship relationship =
                    relationships.get(candidate.getCandidateId());
            boolean alreadyConnected = relationship != null
                    && (relationship.viewerFollowsTarget() || relationship.friends());
            if (decision != null && decision.isAllowed() && !alreadyConnected
                    && !pending.contains(candidate.getCandidateId())) {
                permitted.add(candidate);
            }
        }
        if (permitted.size() < live.size()) {
            log.debug("Recommendation filter dropped {} of {} {} candidates for {}",
                    live.size() - permitted.size(), live.size(), domain, viewer.userId());
        }
        return permitted;
    }

    // ------------------------------------------------------------------ stage 4: diversify

    /**
     * Caps how many entries one owner may contribute.
     *
     * <p>For {@code USER}-typed domains the owner <em>is</em> the candidate, so the cap is trivially satisfied and
     * the stage is a no-op. {@code POSTS} does not come through here: its owner is the post's author, which the
     * candidate row does not carry, so {@link PostCandidateGenerator#diversify} applies the per-author cap (and the
     * source mix) itself.
     */
    private List<CandidateEntity> diversify(RecommendationDomain domain,
                                            List<CandidateEntity> permitted, int size) {
        int cap = domain.maxPerOwner();
        if (cap == Integer.MAX_VALUE || typeFor(domain) == CandidateEntity.CandidateType.USER) {
            return permitted.size() > size ? permitted.subList(0, size) : permitted;
        }
        Map<UUID, Integer> perOwner = new HashMap<>();
        List<CandidateEntity> out = new ArrayList<>(size);
        for (CandidateEntity candidate : permitted) {
            if (out.size() >= size) {
                break;
            }
            // The owner is not on the candidate row — it is on whatever the candidate points at — so this uses the
            // candidate's own id as its owner for non-user domains. That makes the cap a no-op today rather than
            // wrong, and it is recorded here so the next person wires a real owner rather than assuming it works.
            UUID owner = candidate.getCandidateId();
            int used = perOwner.getOrDefault(owner, 0);
            if (used >= cap) {
                continue;
            }
            perOwner.put(owner, used + 1);
            out.add(candidate);
        }
        return out;
    }

    // ------------------------------------------------------------------ stage 5: record

    /**
     * Records that these were shown.
     *
     * <p>Written on the read, so the accept rate has a denominator. Without it a rising follow count could be the
     * recommender working or the product growing, and the two are indistinguishable.
     */
    private void record(UUID viewerId, RecommendationDomain domain, List<CandidateEntity> shown,
                        Instant now) {
        if (shown.isEmpty()) {
            return;
        }
        List<ImpressionEntity> rows = new ArrayList<>(shown.size());
        for (int position = 0; position < shown.size(); position++) {
            rows.add(ImpressionEntity.of(Uuid7.generate(), viewerId, domain,
                    shown.get(position).getCandidateId(), position,
                    ImpressionEntity.Outcome.SHOWN, now));
        }
        impressions.saveAll(rows);
    }

    // ------------------------------------------------------------------ feedback

    /**
     * Records that the viewer acted on a recommendation.
     *
     * <p>Called by a client after a follow or a join that came from a suggestion. Not inferred server-side from the
     * follow itself, deliberately: a follow has many origins and attributing every one to the recommender would
     * make the accept rate meaningless.
     */
    @Transactional
    public void accept(NexoraPrincipal viewer, RecommendationDomain domain, UUID candidateId) {
        requireFeedbackOwner(viewer, candidateId);
        resolve(viewer, domain, candidateId, ImpressionEntity.Outcome.ACCEPTED);
    }

    /**
     * Records a dismissal, which also suppresses the candidate from future sets.
     *
     * <p>The suppression is the point. A "not interested" that only hid one card would bring the same suggestion
     * back on the next refresh, which is the most common complaint about recommendation surfaces.
     */
    @Transactional
    public void dismiss(NexoraPrincipal viewer, RecommendationDomain domain, UUID candidateId) {
        requireFeedbackOwner(viewer, candidateId);
        if (domain == RecommendationDomain.POSTS) {
            // A post dismissal is also feed's "not interested" (feedKind DISCOVER): the author stops being
            // recommended on Discover and here, and Home demotes them. Resolved through the privacy gate first, so a
            // post the viewer cannot see is a 404 rather than a recorded signal.
            feedSignals.recordNotInterested(viewer, candidateId);
        }
        resolve(viewer, domain, candidateId, ImpressionEntity.Outcome.DISMISSED);
        // Removed from the live set immediately, not only from the next generation. A dismissal that took effect on
        // the next cache cycle would leave the card there for up to a day.
        //
        // Across every domain that names the same kind of thing: PEOPLE and CREATORS both suggest a person, and
        // "not interested" in somebody under one heading reappearing under the other a second later reads as the
        // control being ignored.
        for (RecommendationDomain sibling : siblingsOf(domain)) {
            candidates.deleteOwnCandidate(viewer.userId(), sibling.name(), candidateId);
        }
    }

    /** The domains whose candidates are the same kind of entity, including {@code domain} itself. */
    private static List<RecommendationDomain> siblingsOf(RecommendationDomain domain) {
        CandidateEntity.CandidateType type = typeFor(domain);
        return java.util.Arrays.stream(RecommendationDomain.values())
                .filter(candidate -> typeFor(candidate) == type)
                .toList();
    }

    private Set<UUID> dismissedAmong(UUID viewerId, RecommendationDomain domain, List<UUID> candidateIds) {
        if (candidateIds.isEmpty()) {
            return Set.of();
        }
        return Set.copyOf(impressions.findDismissedAmong(viewerId,
                siblingsOf(domain).stream().map(RecommendationDomain::name).toList(), candidateIds));
    }

    private void requireFeedbackOwner(NexoraPrincipal viewer, UUID candidateId) {
        if (candidateId == null) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }
        // Even without an impression row, concurrent feedback has one durable owner to lock.
        var state = accounts.lockStateForSecurityChange(viewer.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!state.canAuthenticate()) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        if (!state.canWrite()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
    }

    private void resolve(NexoraPrincipal viewer, RecommendationDomain domain, UUID candidateId,
                         ImpressionEntity.Outcome outcome) {
        boolean dismissal = outcome == ImpressionEntity.Outcome.DISMISSED;
        // Preserve a terminal acceptance as an historical metric, but do not let it prevent a later
        // explicit dismissal from suppressing future suggestions. Repeating a dismissal in the same
        // domain cannot add another synthetic impression.
        if (dismissal && !impressions.findDismissedAmong(viewer.userId(), List.of(domain.name()),
                List.of(candidateId)).isEmpty()) {
            return;
        }

        var latest = impressions.findLatest(viewer.userId(), domain.name(), candidateId);
        if (latest.isPresent() && latest.get().getOutcome() == ImpressionEntity.Outcome.SHOWN) {
            latest.get().resolve(outcome);
            impressions.save(latest.get());
        } else if (latest.isEmpty() || dismissal) {
            // Existing historical/no-impression reporting convention: position zero. The previous
            // acceptance remains intact while a new explicit dismissal becomes durable.
            impressions.save(ImpressionEntity.of(Uuid7.generate(), viewer.userId(),
                    domain, candidateId, 0, outcome, clock.instant()));
        }
    }

    /**
     * Accept and dismiss rates per domain, for the operator dashboard.
     *
     * <p>Both numbers, always. Brief §47 requires counter-metrics, and a recommender whose accept rate rises while
     * its dismiss rate rises faster is getting worse — which is invisible if only one is reported.
     */
    @Transactional(readOnly = true)
    public List<DomainQuality> quality(Duration window) {
        Instant since = clock.instant().minus(window);
        Map<String, long[]> byDomain = new HashMap<>();
        for (Object[] row : impressions.countByDomainAndOutcome(since)) {
            String domain = (String) row[0];
            String outcome = (String) row[1];
            long count = ((Number) row[2]).longValue();
            long[] totals = byDomain.computeIfAbsent(domain, key -> new long[3]);
            switch (outcome) {
                case "SHOWN" -> totals[0] += count;
                case "ACCEPTED" -> totals[1] += count;
                case "DISMISSED" -> totals[2] += count;
                default -> {
                    // A future outcome value. Counted into shown so the denominator stays whole rather than being
                    // silently dropped.
                    totals[0] += count;
                }
            }
        }
        List<DomainQuality> out = new ArrayList<>(byDomain.size());
        byDomain.forEach((domain, totals) -> {
            long shown = totals[0] + totals[1] + totals[2];
            out.add(new DomainQuality(domain, shown, totals[1], totals[2],
                    shown == 0 ? 0d : (double) totals[1] / shown,
                    shown == 0 ? 0d : (double) totals[2] / shown));
        });
        return List.copyOf(out);
    }

    /**
     * @param acceptRate  accepted ÷ shown
     * @param dismissRate dismissed ÷ shown. The counter-metric; a rise here outweighs a rise in the accept rate
     */
    public record DomainQuality(
            String domain,
            long shown,
            long accepted,
            long dismissed,
            double acceptRate,
            double dismissRate
    ) {
    }
}
