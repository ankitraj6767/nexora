package com.nexora.feed.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.socialgraph.api.Relationship;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * Scores a feed candidate.
 *
 * <h2>Pure, and deliberately so</h2>
 * No repositories, no I/O, no clock field. Every input arrives as an argument. That is what makes the ranking
 * testable as a function — the same candidate always scores the same — and it is the same discipline
 * {@code VisibilityEvaluator} follows for the same reason. A ranker that could load data would grow a query
 * per candidate and the N+1 would appear only under a real feed page.
 *
 * <h2>This is a heuristic, and it is honest about that</h2>
 * The brief's formula, with weights from {@code nexora.feed.weights} so they can be tuned without a deploy and
 * a metric change can be attributed to a weight version. There is <b>no machine learning here</b>.
 *
 * <p>All nine terms are computed from signals that genuinely exist: recency, relationship, engagement counts,
 * structural quality, negative signals, safety (moderators' labels and reach limits), interest, spam, and
 * conversation outcomes.
 *
 * <p>{@code conversationProbability} is fed by {@link Candidate#conversation()}: a smoothed estimate of how often an
 * impression of this <em>kind</em> — relationship bucket × feed source — was followed by the viewer commenting or
 * replying within 24 hours, normalised so the most conversational bucket is 1 ({@link FeedConversationModel}). It is
 * learned from recorded outcomes ({@code feed_seen_marker.conversed} → {@code feed_conversation_outcome_daily},
 * V1055), aggregated so nothing about an individual viewer, author or post is used, and it is exactly zero until
 * enough outcomes exist to trust it.
 *
 * <p>{@code spamPenalty} is fed by {@link Candidate#spam()}, which {@code FeedService} computes from two batched
 * reads per page and nothing else: the author's computed account risk ({@code security_account_risk} through the
 * platform {@code RiskScores} port, 0..1) and whether the post links to a domain on the SUSPICIOUS reputation list
 * ({@code posts_post.link_suspicious}). It is a heuristic over recorded abuse evidence, not a spam classifier: an
 * author with no assessment and a post with no flagged link score zero on it, which is the honest answer. It does
 * not read the post's text, and it does not read SimHash duplicates directly — those reach the author's risk as
 * {@code DUPLICATE_CONTENT} signals.
 *
 * <p>{@code userInterest} is a tag overlap, not a topic model, and says so: it is the share of a candidate's
 * hashtags that the viewer follows explicitly or that their chosen interests map to (see {@link FeedInterest}).
 * A post with no hashtags scores zero on it, which is the honest answer — nothing about it is known to match.
 * Posts carry no topic classification, so interests reach the ranker only through the tags each interest is
 * defined to cover.
 *
 * <p>Returning a plausible-looking number from a made-up model would be the worst option: it would look like
 * personalisation while being noise, and no metric would reveal it. When the data exists these slot in as extra
 * terms and the interface does not change, which is the point of building the feed this way now.
 */
@Component
public class FeedRanker {

    private final NexoraProperties.FeedWeights weights;
    /**
     * {@link RankingVariant#TREATMENT}'s weights: the control set with the two personalised terms — relationship and
     * interest — replaced from {@code nexora.feed.personalisation.treatment}. Same terms, same clamps, same
     * formula; only the budget between them moves, so every invariant {@code FeedRankerTest} holds for control
     * (each term bounded by its weight) holds here too.
     */
    private final NexoraProperties.FeedWeights treatment;
    private final Duration halfLife;

    public FeedRanker(NexoraProperties properties) {
        this(properties, FeedPersonalisationProperties.defaults());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public FeedRanker(NexoraProperties properties, FeedPersonalisationProperties personalisation) {
        this.weights = properties.feed().weights();
        this.halfLife = properties.feed().weights().freshnessHalfLife();
        FeedPersonalisationProperties.Treatment boost = personalisation.treatment();
        int version = boost.version() == weights.version() ? weights.version() + 1000 : boost.version();
        this.treatment = new NexoraProperties.FeedWeights(
                version,
                weights.freshness(),
                boost.relationshipStrength(),
                weights.engagementQuality(),
                boost.userInterest(),
                weights.conversationProbability(),
                weights.contentQuality(),
                weights.spamPenalty(),
                weights.repetitionPenalty(),
                weights.safetyPenalty(),
                weights.freshnessHalfLife());
    }

    /**
     * Everything known about one candidate at ranking time.
     *
     * @param postId              the candidate
     * @param authorId            who wrote it
     * @param createdAt           for the freshness term
     * @param relationship        already resolved by the batch loader; never fetched here
     * @param reactionCount       engagement so far
     * @param commentCount        engagement so far, weighted higher than reactions
     * @param notInterestedCount  recent {@code NOT_INTERESTED} signals against this author
     * @param seen                whether this viewer has already been shown this post
     * @param authorPostsInPage   how many posts by this author are already in the page being built
     * @param safety              the demotion-relevant part of this post's moderation state, never null
     * @param interest            tag overlap with the viewer's followed hashtags and interests, 0..1, computed
     *                            by {@link FeedInterest} from one batched lookup for the whole candidate set.
     *                            Clamped here, so no caller can make the term exceed its weight
     * @param spam                abuse evidence against this candidate, 0..1: the larger of the author's computed
     *                            account risk and {@link #SUSPICIOUS_LINK_SPAM} when the post links to a SUSPICIOUS
     *                            domain. Clamped here, like interest
     * @param conversation        the {@link FeedConversationModel} feature for this candidate's bucket, 0..1; 0 when
     *                            the model has no data. Clamped here, like interest
     */
    public record Candidate(
            UUID postId,
            UUID authorId,
            Instant createdAt,
            Relationship relationship,
            int reactionCount,
            int commentCount,
            int notInterestedCount,
            boolean seen,
            int authorPostsInPage,
            Safety safety,
            double interest,
            double spam,
            double conversation
    ) {

        public Candidate {
            // Normalised at the boundary so the scorer needs no null check on a field that decides a demotion.
            // A null here would otherwise be indistinguishable from "no label", and getting that backwards
            // silently disables the safety term for every post — which is how this term spent its first
            // several releases at zero in the first place.
            safety = safety == null ? Safety.NONE : safety;
            interest = Double.isFinite(interest) ? Math.max(0, Math.min(1, interest)) : 0;
            // Clamped like interest, so no caller can make the spam term exceed its weight.
            spam = Double.isFinite(spam) ? Math.max(0, Math.min(1, spam)) : 0;
            conversation = Double.isFinite(conversation) ? Math.max(0, Math.min(1, conversation)) : 0;
        }

        /** A candidate with no conversation estimate — the shape before the conversation term existed. */
        public Candidate(UUID postId, UUID authorId, Instant createdAt, Relationship relationship,
                         int reactionCount, int commentCount, int notInterestedCount, boolean seen,
                         int authorPostsInPage, Safety safety, double interest, double spam) {
            this(postId, authorId, createdAt, relationship, reactionCount, commentCount, notInterestedCount,
                    seen, authorPostsInPage, safety, interest, spam, 0);
        }

        /** A candidate with no spam evidence — the shape before the spam term existed. */
        public Candidate(UUID postId, UUID authorId, Instant createdAt, Relationship relationship,
                         int reactionCount, int commentCount, int notInterestedCount, boolean seen,
                         int authorPostsInPage, Safety safety, double interest) {
            this(postId, authorId, createdAt, relationship, reactionCount, commentCount, notInterestedCount,
                    seen, authorPostsInPage, safety, interest, 0, 0);
        }

        /** A candidate with no interest signal — the shape before the interest term existed. */
        public Candidate(UUID postId, UUID authorId, Instant createdAt, Relationship relationship,
                         int reactionCount, int commentCount, int notInterestedCount, boolean seen,
                         int authorPostsInPage, Safety safety) {
            this(postId, authorId, createdAt, relationship, reactionCount, commentCount, notInterestedCount,
                    seen, authorPostsInPage, safety, 0, 0, 0);
        }
    }

    /**
     * What a moderator's label says, reduced to what ranking is entitled to act on.
     *
     * <h2>Why not the whole label</h2>
     * {@code ContentSafety.Label} also carries {@code hidesContent} and {@code blockedRegions}. Neither belongs
     * here, and passing the whole record would invite a later change to read them. Withholding content is the
     * privacy gate's decision and it makes it during hydration, after ranking; a ranker that also acted on
     * {@code hidesContent} would be a second, weaker place that decides what a viewer may see, and the weaker
     * one would eventually disagree.
     *
     * <p>So this carries only the moderation states that leave an item <em>visible</em> — two labels and the
     * reach limit — which is precisely the set
     * where ranking is the only lever available.
     *
     * @param interstitial  the item is marked {@code SENSITIVE}: shown behind a click-through warning
     * @param ageRestricted the item is marked {@code AGE_RESTRICTED}. Note the ranker only ever sees this for a
     *                      viewer the gate already decided is an adult, so it is a demotion and not a refusal
     * @param reachLimited  the item is under an active {@code CONTENT_REACH_LIMIT} ({@code moderation.api.ReachLimits}).
     *                      Visible, deliberately — a reach limit never gates reading — so, like the two labels,
     *                      ranking is the only lever and demotion is the whole of the enforcement here
     */
    public record Safety(boolean interstitial, boolean ageRestricted, boolean reachLimited) {

        public static final Safety NONE = new Safety(false, false, false);

        /** The two labels, with no reach limit — the shape before reach limits were readable. */
        public Safety(boolean interstitial, boolean ageRestricted) {
            this(interstitial, ageRestricted, false);
        }

        public boolean isNone() {
            return !interstitial && !ageRestricted && !reachLimited;
        }
    }

    /**
     * The composite score. Higher ranks earlier.
     *
     * @param now the reference time, passed in rather than read, so a ranking pass is reproducible
     */
    public double score(Candidate candidate, Instant now) {
        return score(candidate, now, weights);
    }

    /** The composite score under a variant's weight set. {@code null} is control. */
    public double score(Candidate candidate, Instant now, RankingVariant variant) {
        return score(candidate, now, variant == RankingVariant.TREATMENT ? treatment : weights);
    }

    private double score(Candidate candidate, Instant now, NexoraProperties.FeedWeights weights) {
        double score = 0;

        score += weights.freshness() * freshness(candidate.createdAt(), now);
        score += weights.relationshipStrength() * relationshipStrength(candidate.relationship());
        score += weights.engagementQuality()
                * engagementQuality(candidate.reactionCount(), candidate.commentCount());

        // Interest is a normalised tag overlap, already clamped to 0..1 by Candidate — see FeedInterest.
        score += weights.userInterest() * candidate.interest();

        // Conversation: the smoothed reply-outcome rate of this candidate's bucket, normalised to 0..1 and clamped
        // by Candidate, so the term never exceeds its weight. Zero when the model has no data — see
        // FeedConversationModel.
        score += weights.conversationProbability() * candidate.conversation();

        score += weights.contentQuality() * contentQuality(candidate);

        score -= weights.spamPenalty() * candidate.spam();
        score -= weights.repetitionPenalty() * repetition(candidate);
        score -= weights.safetyPenalty() * safety(candidate.safety());

        return score;
    }

    /**
     * Demotion for a post a moderator has labelled but not removed.
     *
     * <h2>What this closes</h2>
     * The term was a literal zero, so {@code CONTENT_LABEL_SENSITIVE} and {@code CONTENT_LABEL_AGE_RESTRICTED}
     * had no effect on ranking whatsoever. A reviewer could label a post sensitive, watch the case close, and the
     * post carried on leading the feed exactly as before — the label changed how it was <em>rendered</em> (a
     * click-through warning) and not how far it travelled, which is most of what labelling something sensitive is
     * supposed to mean.
     *
     * <h2>These are demotions, not refusals, and that is the whole reason the term is safe to implement</h2>
     * Both labels leave the item visible. {@code REMOVED} and {@code PENDING_REVIEW} set
     * {@code hidesContent} and are dropped by the privacy gate during hydration, so they never reach a reader
     * whatever this returns — which is why {@link Safety} deliberately cannot see them. An age-restricted item
     * reaches this method only for a viewer the gate has already decided is an adult.
     *
     * <h2>The magnitudes, and why age-restricted is not 1.0</h2>
     * {@code safetyPenalty} ships at weight {@code 3.0} — by far the largest in the set, and larger than the
     * maximum of any positive term. So a return of {@code 1.0} would put an item below every unlabelled post in
     * the page under all circumstances, which is removal by another name and is not what a label means.
     *
     * <p>{@code 0.5} for sensitive and {@code 0.8} for age-restricted instead: both are strong enough that a
     * labelled post has to be considerably better on every other signal to hold a high slot, and neither is an
     * automatic last place. Age-restricted is the heavier of the two because an adult viewer consenting to see
     * such content at all is not the same as asking for it to lead their feed.
     *
     * <p>Capped at {@code 1.0} for the both-labels case, so this term obeys the same 0..1 discipline as every
     * other — the invariant {@code FeedRankerTest.noTermCanContributeMoreThanItsWeight} exists to protect, and
     * which the engagement term was once found to be breaking.
     *
     * <h2>Reach limits, the driver this term was designed for</h2>
     * {@code DecisionEntity.Action.CONTENT_REACH_LIMIT} is the enforcement that exists <em>only</em> to reduce
     * distribution — {@code EnforcementService} declines to write a safety label for it because "a label would
     * additionally gate the content for viewers who follow the author, which is not what limiting reach means".
     * It used to be unreachable here: the decision left no row keyed by content id. It now writes
     * {@code moderation_reach_limit}, exposed through {@code moderation.api.ReachLimits}, and arrives as
     * {@link Safety#reachLimited()}.
     *
     * <p>{@code 0.75}, so {@code 2.25} of score under the shipped weight: more than any single positive term can
     * contribute (relationship's ceiling is {@code 1.2}), so a limited post never leads on one strength alone, and
     * well short of the roughly four points the positive terms can sum to, so a close friend's fresh, discussed
     * post that happens to be limited can still appear above a stranger's idle one. That is the definition of a
     * strong demotion that is not a removal — and "not a removal" is the point: the author's followers chose to
     * follow them, and the reach limit exists to stop the post travelling to people who did not.
     *
     * <p>Heavier than {@code SENSITIVE} ({@code 0.5}) because a reach limit is a decision about distribution,
     * where a sensitivity label is a warning about presentation; lighter than {@code AGE_RESTRICTED} ({@code 0.8})
     * because an age restriction additionally expresses that an adult who may see it has not asked for it to lead
     * their feed. The combined penalty is still capped at {@code 1.0}. On surfaces whose only purpose is reach —
     * discover, trending, recommendations — a limited post is excluded outright rather than demoted; those
     * exclusions live in their callers, not here.
     */
    private double safety(Safety safety) {
        if (safety.isNone()) {
            return 0;
        }
        double penalty = 0;
        if (safety.interstitial()) {
            penalty += 0.5;
        }
        if (safety.ageRestricted()) {
            penalty += 0.8;
        }
        if (safety.reachLimited()) {
            penalty += REACH_LIMIT_PENALTY;
        }
        return Math.min(1.0, penalty);
    }

    /**
     * Exponential decay on age, halving every {@code freshnessHalfLife}.
     *
     * <p>Exponential rather than a linear cutoff because a cliff produces a visible discontinuity — posts
     * vanish from the feed the instant they cross an arbitrary age — while decay lets a genuinely good older
     * post still place above a fresh mediocre one, which is the behaviour people expect from a ranked feed.
     */
    private double freshness(Instant createdAt, Instant now) {
        if (createdAt == null || now == null) {
            return 0;
        }
        double ageSeconds = Math.max(0, Duration.between(createdAt, now).toSeconds());
        double halfLifeSeconds = Math.max(1, halfLife.toSeconds());
        return Math.pow(0.5, ageSeconds / halfLifeSeconds);
    }

    /**
     * How close the viewer is to the author.
     *
     * <p>Ordered by how deliberate the connection is. A close-friend designation is an explicit choice about a
     * specific person and outranks a friendship, which outranks a mutual follow, which outranks a one-way
     * follow. A muted author scores zero here rather than negative: muting shapes distribution and this term
     * is the distribution, so removing the boost is the correct expression of it.
     */
    private double relationshipStrength(Relationship relationship) {
        if (relationship == null) {
            return 0;
        }
        if (relationship.viewerMutedTarget()) {
            return 0;
        }
        if (relationship.self()) {
            return 0.6;
        }
        if (relationship.targetListsViewerAsCloseFriend()) {
            return 1.0;
        }
        if (relationship.friends()) {
            return 0.85;
        }
        if (relationship.mutualFollow()) {
            return 0.7;
        }
        if (relationship.viewerFollowsTarget()) {
            return 0.5;
        }
        if (relationship.friendOfFriend()) {
            return 0.3;
        }
        return 0.1;
    }

    /**
     * Engagement, with comments worth more than reactions and both compressed.
     *
     * <p>{@code log1p} rather than the raw count, because linear engagement makes the feed a popularity
     * ranking: one post with 50 000 reactions would outrank everything a viewer's friends wrote, forever. The
     * compression means the difference between 10 and 100 matters and the difference between 10 000 and
     * 100 000 barely does — which matches how much those gaps actually say about whether one person wants to
     * read it.
     *
     * <p>Comments are weighted higher because writing one costs more than tapping a reaction, so it is the
     * better signal of the "meaningful interaction" the product optimises for instead of time spent.
     *
     * <p>And it is <b>clamped</b>, which is the part that actually delivers the promise above. See the body.
     */
    private double engagementQuality(int reactions, int comments) {
        double r = Math.log1p(Math.max(0, reactions));
        double c = Math.log1p(Math.max(0, comments)) * 1.6;

        /*
         * Clamped to 1, because this was the only term in the ranker that was not.
         *
         * `log1p` slows growth; it does not bound it. Unclamped, a post carrying 100 000 reactions and
         * 20 000 comments scored about 1.82 here — so this one term could contribute more than the entire
         * relationship term's maximum of 1.2, and the value was free to keep climbing with no ceiling at
         * all. Every other term is a normalised 0..1 multiplied by its weight, and the weights in
         * application.yml are readable as a budget only if that holds. It did not hold here, which meant
         * the configured weights did not describe the actual influence of each signal.
         *
         * Found by FeedRankerTest while asserting what the paragraph above appears to claim.
         *
         * The clamp is reached at roughly a hundred reactions and a hundred comments — a genuinely popular
         * post, and precisely the region where the compression argument says further growth should stop
         * mattering. Everything below it is unchanged.
         *
         * What this deliberately does NOT promise: that a followed account's popular post cannot outrank a
         * friend's quiet one. It can, and it should — the reader follows them, and the alternative is a
         * feed that buries everything anybody is talking about behind a friend's every idle post. What is
         * now structural is that engagement cannot exceed its configured share.
         */
        return Math.min(1.0, (r + c) / 12.0);
    }

    /**
     * Structural quality signals only.
     *
     * <p>No classifier. What is measurable today: a post nobody has interacted with at all is slightly
     * demoted relative to one with any engagement, which is enough to keep a wall of zero-engagement
     * automated posts from dominating a page.
     */
    private double contentQuality(Candidate candidate) {
        boolean anyEngagement = candidate.reactionCount() > 0 || candidate.commentCount() > 0;
        return anyEngagement ? 0.5 : 0.2;
    }

    /**
     * Penalty for repetition, from two sources.
     *
     * <p>Already-seen posts are pushed down rather than removed, so returning to the feed does not present a
     * jarringly empty page — but they should not lead it. Several posts by one author in one page is the other
     * half: without this term a single prolific account fills the whole feed, which reads as a bug even when
     * the ranking is behaving exactly as configured.
     */
    private double repetition(Candidate candidate) {
        double penalty = 0;
        if (candidate.seen()) {
            penalty += 0.8;
        }
        penalty += Math.min(1.0, candidate.authorPostsInPage() * 0.35);
        penalty += Math.min(1.5, candidate.notInterestedCount() * 0.75);
        return penalty;
    }

    /**
     * The spam value of a post linking to a SUSPICIOUS domain, before {@code spamPenalty}.
     *
     * <p>Half the term: a staff member judged the domain worth watching, not worth blocking, so the demotion is
     * real (one point under the shipped weight of 2.0 — more than the whole content-quality term) and well short of
     * what a high-risk author costs. Combined with author risk by {@code max}, not sum, so the term stays in 0..1.
     */
    public static final double SUSPICIOUS_LINK_SPAM = 0.5;

    /** The spam input for a candidate: the larger of author risk (0..1) and the suspicious-link value. */
    public static double spamOf(double authorRisk, boolean suspiciousLink) {
        double risk = Double.isFinite(authorRisk) ? Math.max(0, Math.min(1, authorRisk)) : 0;
        return Math.max(risk, suspiciousLink ? SUSPICIOUS_LINK_SPAM : 0);
    }

    /** The safety-term contribution of an active reach limit, before {@code safetyPenalty}. See {@link #safety}. */
    static final double REACH_LIMIT_PENALTY = 0.75;

    /** Which weight set produced a score. Recorded so a metric shift can be attributed to a change. */
    public int weightsVersion() {
        return weights.version();
    }

    /** The version a variant's pages report as {@code rankingVersion}. */
    public int weightsVersion(RankingVariant variant) {
        return variant == RankingVariant.TREATMENT ? treatment.version() : weights.version();
    }
}
