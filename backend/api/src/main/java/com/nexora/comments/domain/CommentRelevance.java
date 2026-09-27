package com.nexora.comments.domain;

import java.time.Duration;
import java.time.Instant;

/**
 * The {@code RELEVANT} comment order, as a pure function.
 *
 * <h2>What it is, honestly</h2>
 * A heuristic over signals the comment row already carries. No model, no per-viewer personalisation: two viewers
 * reading the same thread at the same moment see the same order, which is also what makes the order explainable
 * to the author who asks why a comment is at the top.
 *
 * <h2>The terms</h2>
 * <ul>
 *   <li><b>Engagement</b> — {@code log1p(reactions) + 1.5 × log1p(replies)}. Compressed for the same reason the
 *       feed compresses it: linear counts turn a thread into a popularity contest that the first viral comment
 *       wins for ever. Replies weigh more than reactions because writing one costs more than tapping one, and a
 *       comment that started a conversation is what "relevant" most plausibly means.</li>
 *   <li><b>Recency</b> — halves every {@link #HALF_LIFE}. It both scales engagement (an old comment's engagement
 *       counts for somewhat less, never for nothing) and adds a small bonus of its own, so a fresh comment is not
 *       invisible under a thread that already has winners.</li>
 *   <li><b>The post author</b> — a comment written by the post's author gets {@link #AUTHOR_COMMENT_BOOST}, and a
 *       root the author replied to gets {@link #AUTHOR_REPLY_BOOST}. Both are conversational signals the author
 *       chose to give, and both are the ones readers most often scroll looking for.</li>
 * </ul>
 *
 * <p>Pinned comments are not scored at all: they lead the first page by construction, in the service, because a
 * pin is an explicit instruction and a score that could be outranked would make it a suggestion.
 */
public final class CommentRelevance {

    /** Twelve hours: a comment section is mostly read within a day of the post. */
    static final Duration HALF_LIFE = Duration.ofHours(12);

    static final double REPLY_WEIGHT = 1.5;
    static final double AUTHOR_COMMENT_BOOST = 1.0;
    static final double AUTHOR_REPLY_BOOST = 0.75;
    static final double RECENCY_BONUS = 0.5;

    private CommentRelevance() {
    }

    /**
     * The score. Higher sorts earlier. Deterministic for a fixed {@code now}, which is what lets a cursor re-derive
     * the same order on the next page — the reference time travels in the cursor.
     *
     * @param byPostAuthor       the comment was written by the post's author
     * @param postAuthorReplied  the post's author replied somewhere in this comment's thread
     */
    public static double score(int reactions, int replies, Instant createdAt, Instant now,
                               boolean byPostAuthor, boolean postAuthorReplied) {
        double engagement = Math.log1p(Math.max(0, reactions))
                + REPLY_WEIGHT * Math.log1p(Math.max(0, replies));
        double recency = recency(createdAt, now);
        double score = engagement * (0.4 + 0.6 * recency) + RECENCY_BONUS * recency;
        if (byPostAuthor) {
            score += AUTHOR_COMMENT_BOOST;
        }
        if (postAuthorReplied) {
            score += AUTHOR_REPLY_BOOST;
        }
        return score;
    }

    /** {@code 1.0} for a comment written now, halving every {@link #HALF_LIFE}; a future timestamp is clamped. */
    static double recency(Instant createdAt, Instant now) {
        if (createdAt == null || now == null) {
            return 0;
        }
        double ageSeconds = Math.max(0, Duration.between(createdAt, now).toSeconds());
        return Math.pow(0.5, ageSeconds / HALF_LIFE.toSeconds());
    }
}
