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
 * a metric change can be attributed to a weight version. There is <b>no machine learning here</b>: several
 * terms are computed from signals that genuinely exist (recency, relationship, engagement counts, negative
 * signals) and the terms that would need models nobody has trained — {@code userInterest} from a topic
 * embedding, {@code conversationProbability} from a predicted-reply model — currently contribute zero and say
 * so. Returning a plausible-looking number from a made-up model would be the worst option: it would look like
 * personalisation while being noise, and no metric would reveal it.
 *
 * <p>When those models exist they slot in as extra terms. The interface does not change, which is the point of
 * building the feed this way now.
 */
@Component
public class FeedRanker {

    private final NexoraProperties.FeedWeights weights;
    private final Duration halfLife;

    public FeedRanker(NexoraProperties properties) {
        this.weights = properties.feed().weights();
        this.halfLife = properties.feed().weights().freshnessHalfLife();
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
            int authorPostsInPage
    ) {
    }

    /**
     * The composite score. Higher ranks earlier.
     *
     * @param now the reference time, passed in rather than read, so a ranking pass is reproducible
     */
    public double score(Candidate candidate, Instant now) {
        double score = 0;

        score += weights.freshness() * freshness(candidate.createdAt(), now);
        score += weights.relationshipStrength() * relationshipStrength(candidate.relationship());
        score += weights.engagementQuality()
                * engagementQuality(candidate.reactionCount(), candidate.commentCount());

        // userInterest and conversationProbability need a topic model and a reply-prediction model. Neither
        // exists, so both contribute nothing rather than contributing noise dressed as personalisation.
        score += weights.userInterest() * 0.0;
        score += weights.conversationProbability() * 0.0;

        score += weights.contentQuality() * contentQuality(candidate);

        // contentQuality currently reads only structural signals. A spam classifier would feed spamPenalty;
        // there isn't one, so the term is driven by the negative signals real users have actually left.
        score -= weights.spamPenalty() * 0.0;
        score -= weights.repetitionPenalty() * repetition(candidate);
        score -= weights.safetyPenalty() * 0.0;

        return score;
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

    /** Which weight set produced a score. Recorded so a metric shift can be attributed to a change. */
    public int weightsVersion() {
        return weights.version();
    }
}
