package com.nexora.stories.domain;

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
 * One viewer's vote in one story poll.
 *
 * <p>The primary key is {@code (sticker_id, voter_id)}: one vote per person per poll, as a constraint rather than
 * as a check a concurrent request could slip past. A vote is not changeable — a story poll is a quick tap, and
 * letting people move their vote after seeing the results turns it into a bandwagon.
 */
@Entity
@Table(name = "stories_poll_vote")
@IdClass(StoryPollVoteEntity.Key.class)
public class StoryPollVoteEntity {

    @Id
    @Column(name = "sticker_id", nullable = false, updatable = false)
    private UUID stickerId;

    @Id
    @Column(name = "voter_id", nullable = false, updatable = false)
    private UUID voterId;

    @Column(name = "story_id", nullable = false, updatable = false)
    private UUID storyId;

    @Column(name = "option_index", nullable = false, updatable = false)
    private short optionIndex;

    @Column(name = "voted_at", nullable = false, updatable = false)
    private Instant votedAt;

    protected StoryPollVoteEntity() {
        // JPA
    }

    public static StoryPollVoteEntity of(UUID stickerId, UUID storyId, UUID voterId, int optionIndex,
                                         Instant now) {
        StoryPollVoteEntity vote = new StoryPollVoteEntity();
        vote.stickerId = stickerId;
        vote.storyId = storyId;
        vote.voterId = voterId;
        vote.optionIndex = (short) optionIndex;
        vote.votedAt = now;
        return vote;
    }

    public UUID getStickerId() {
        return stickerId;
    }

    public UUID getVoterId() {
        return voterId;
    }

    public UUID getStoryId() {
        return storyId;
    }

    public int getOptionIndex() {
        return optionIndex;
    }

    public Instant getVotedAt() {
        return votedAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private UUID stickerId;
        private UUID voterId;

        public Key() {
        }

        public Key(UUID stickerId, UUID voterId) {
            this.stickerId = stickerId;
            this.voterId = voterId;
        }

        @Override
        public boolean equals(Object other) {
            return other instanceof Key key
                    && Objects.equals(stickerId, key.stickerId)
                    && Objects.equals(voterId, key.voterId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(stickerId, voterId);
        }
    }
}
