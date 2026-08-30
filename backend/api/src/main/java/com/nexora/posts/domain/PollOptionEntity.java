package com.nexora.posts.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.util.UUID;

/**
 * One choice in a poll.
 *
 * <p>{@code sort_order} is stored rather than derived from insertion, because the author's ordering is
 * authorship: "yes / no / maybe" and "maybe / no / yes" read differently, and a list rendered in whatever
 * order the database returned would reorder itself between page loads.
 */
@Entity
@Table(name = "posts_poll_option")
public class PollOptionEntity {

    public static final int LABEL_MAX = 120;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "poll_id", nullable = false, updatable = false)
    private UUID pollId;

    @Column(name = "label", nullable = false, length = LABEL_MAX)
    private String label;

    @Column(name = "sort_order", nullable = false, updatable = false)
    private short sortOrder;

    /**
     * Selections of this option.
     *
     * <p>Maintained by an atomic {@code UPDATE} in {@code PollOptionRepository.adjustVoteCount} rather than
     * by loading and setting this field. Two people voting at once through JPA would read the same value and
     * write the same increment, losing one — and a poll is precisely the feature where several people click
     * within the same second.
     */
    @Column(name = "vote_count", nullable = false, insertable = false, updatable = false)
    private int voteCount;

    protected PollOptionEntity() {
        // JPA
    }

    private PollOptionEntity(UUID id, UUID pollId, String label, short sortOrder) {
        this.id = id;
        this.pollId = pollId;
        this.label = label;
        this.sortOrder = sortOrder;
        this.voteCount = 0;
    }

    public static PollOptionEntity of(UUID id, UUID pollId, String label, int sortOrder) {
        return new PollOptionEntity(id, pollId, label, (short) sortOrder);
    }

    public UUID getId() {
        return id;
    }

    public UUID getPollId() {
        return pollId;
    }

    public String getLabel() {
        return label;
    }

    public short getSortOrder() {
        return sortOrder;
    }

    public int getVoteCount() {
        return voteCount;
    }
}
