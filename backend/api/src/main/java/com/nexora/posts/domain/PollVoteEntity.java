package com.nexora.posts.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * One selection by one voter.
 *
 * <h2>The primary key includes {@code option_id}, and that is the schema's most important detail</h2>
 * {@code PRIMARY KEY (poll_id, option_id, voter_id)}. It makes selecting the <em>same</em> option twice
 * impossible, which is what multiple-choice polls need — but it does <b>not</b> constrain one voter to one
 * option, because {@code (poll, voterA, option1)} and {@code (poll, voterA, option2)} are different keys.
 *
 * <p>So single-choice enforcement cannot come from the database. It lives in {@code PollService.vote}, which
 * takes a row lock on the poll before checking, because a bare check-then-insert loses to a double-tap on a
 * flaky connection — and the visible result would be a poll whose percentages sum to more than 100.
 *
 * <p>The clean fix is a partial unique index, which needs a denormalised {@code single_choice} column on this
 * table (the flag lives on {@code posts_poll}, and a partial index cannot reach across tables). That is a
 * migration and is recorded in {@code TODO.md}; the lock is correct in the meantime, at the cost of
 * serialising voters on one poll.
 */
@Entity
@Table(name = "posts_poll_vote")
@IdClass(PollVoteEntity.Key.class)
public class PollVoteEntity {

    @Id
    @Column(name = "poll_id", nullable = false, updatable = false)
    private UUID pollId;

    @Id
    @Column(name = "option_id", nullable = false, updatable = false)
    private UUID optionId;

    @Id
    @Column(name = "voter_id", nullable = false, updatable = false)
    private UUID voterId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected PollVoteEntity() {
        // JPA
    }

    public PollVoteEntity(UUID pollId, UUID optionId, UUID voterId, Instant createdAt) {
        this.pollId = pollId;
        this.optionId = optionId;
        this.voterId = voterId;
        this.createdAt = createdAt;
    }

    public UUID getPollId() {
        return pollId;
    }

    public UUID getOptionId() {
        return optionId;
    }

    public UUID getVoterId() {
        return voterId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private static final long serialVersionUID = 1L;

        private UUID pollId;
        private UUID optionId;
        private UUID voterId;

        public Key() {
        }

        public Key(UUID pollId, UUID optionId, UUID voterId) {
            this.pollId = pollId;
            this.optionId = optionId;
            this.voterId = voterId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(pollId, key.pollId)
                    && Objects.equals(optionId, key.optionId)
                    && Objects.equals(voterId, key.voterId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(pollId, optionId, voterId);
        }
    }
}
