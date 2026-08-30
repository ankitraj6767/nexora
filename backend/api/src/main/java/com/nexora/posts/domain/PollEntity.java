package com.nexora.posts.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * A poll attached to exactly one post.
 *
 * <p>{@code post_id} is {@code UNIQUE}, so the relationship is one-to-one and a post cannot carry two polls.
 * The poll is a separate table rather than columns on {@code posts_post} because the options are a
 * variable-length list, and because {@code total_votes} is written on a completely different cadence from
 * anything else about the post.
 *
 * <h2>{@code closes_at} is {@code NOT NULL} and has no default</h2>
 * Every poll ends. That is a schema decision this class honours rather than works around: an open-ended poll
 * accumulates votes forever, so its "result" depends on when you looked, and it can never be summarised. The
 * bounds below are the product's, not the schema's.
 */
@Entity
@Table(name = "posts_poll")
public class PollEntity {

    /**
     * The shortest a poll may run.
     *
     * <p>Five minutes. Short enough for a live "which one?" during a stream, long enough that a poll cannot
     * be used to close a vote before anybody who disagrees has seen it.
     */
    public static final Duration MIN_DURATION = Duration.ofMinutes(5);

    /**
     * The longest a poll may run.
     *
     * <p>Seven days. Beyond a week the result stops meaning anything — the audience who saw it on day one
     * and the audience voting on day nine are different populations, and the post has long left every feed.
     */
    public static final Duration MAX_DURATION = Duration.ofDays(7);

    public static final int QUESTION_MAX = 300;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "post_id", nullable = false, updatable = false)
    private UUID postId;

    /**
     * Optional.
     *
     * <p>Nullable because the post body usually *is* the question — forcing a separate question field would
     * make every poll read twice.
     */
    @Column(name = "question", length = QUESTION_MAX)
    private String question;

    @Column(name = "multiple_choice", nullable = false, updatable = false)
    private boolean multipleChoice;

    @Column(name = "closes_at", nullable = false, updatable = false)
    private Instant closesAt;

    /**
     * Distinct voters, not votes cast.
     *
     * <p>The distinction matters for a multiple-choice poll, where one person contributes to several option
     * counts. Summing {@code posts_poll_option.vote_count} would therefore exceed this, and a percentage
     * computed against that sum would be a share of selections rather than a share of people. Clients render
     * "N people voted" from this and each option's share from the option counts, which is why both exist.
     */
    @Column(name = "total_votes", nullable = false)
    private int totalVotes;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected PollEntity() {
        // JPA
    }

    private PollEntity(UUID id, UUID postId, String question, boolean multipleChoice,
                       Instant closesAt, Instant createdAt) {
        this.id = id;
        this.postId = postId;
        this.question = question;
        this.multipleChoice = multipleChoice;
        this.closesAt = closesAt;
        this.totalVotes = 0;
        this.createdAt = createdAt;
    }

    public static PollEntity open(UUID id, UUID postId, String question, boolean multipleChoice,
                                 Instant closesAt, Instant now) {
        return new PollEntity(id, postId, question, multipleChoice, closesAt, now);
    }

    /** Whether voting is still open at {@code now}. */
    public boolean isOpenAt(Instant now) {
        return closesAt.isAfter(now);
    }

    /**
     * Records one more distinct voter.
     *
     * <p>Called once per voter regardless of how many options they picked, which is what keeps
     * {@link #totalVotes} a headcount.
     */
    public void recordVoter() {
        this.totalVotes = this.totalVotes + 1;
    }

    public void withdrawVoter() {
        this.totalVotes = Math.max(0, this.totalVotes - 1);
    }

    public UUID getId() {
        return id;
    }

    public UUID getPostId() {
        return postId;
    }

    public String getQuestion() {
        return question;
    }

    public boolean isMultipleChoice() {
        return multipleChoice;
    }

    public Instant getClosesAt() {
        return closesAt;
    }

    public int getTotalVotes() {
        return totalVotes;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
