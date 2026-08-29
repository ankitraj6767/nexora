package com.nexora.communities.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One of a community's rules.
 *
 * <p>Rules are not decoration. They are the vocabulary a report and a moderation decision cite, which is why
 * they are rows with stable ids and an explicit {@link #sortOrder} rather than a block of text in the
 * community's description: "removed under rule 3" has to resolve to the same rule for the member who reads it
 * and the moderator who applied it, and a free-text list renumbers itself every time somebody edits it.
 *
 * <p>They are readable by anybody who can see the community exists, including a non-member considering a
 * {@code RESTRICTED} one. Putting the terms of joining behind joining would mean every member agreed to terms
 * they could not read.
 */
@Entity
@Table(name = "communities_rule")
public class RuleEntity {

    public static final int TITLE_MAX = 160;
    public static final int DESCRIPTION_MAX = 1000;

    /**
     * Ceiling on how many rules one community may have.
     *
     * <p>Not a technical limit. A list of forty rules is a list nobody reads, and an unreadable rule cannot be
     * the basis of a fair enforcement decision — so the cap protects the enforcement path, not the database.
     */
    public static final int MAX_PER_COMMUNITY = 20;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "community_id", nullable = false, updatable = false)
    private UUID communityId;

    @Column(name = "sort_order", nullable = false)
    private short sortOrder;

    @Column(name = "title", nullable = false, length = TITLE_MAX)
    private String title;

    @Column(name = "description", length = DESCRIPTION_MAX)
    private String description;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected RuleEntity() {
        // JPA
    }

    private RuleEntity(UUID id, UUID communityId, short sortOrder, String title, String description,
                       Instant createdAt) {
        this.id = id;
        this.communityId = communityId;
        this.sortOrder = sortOrder;
        this.title = title;
        this.description = description;
        this.createdAt = createdAt;
    }

    public static RuleEntity of(UUID id, UUID communityId, int sortOrder, String title,
                                String description, Instant now) {
        return new RuleEntity(id, communityId, (short) sortOrder, title, description, now);
    }

    // ------------------------------------------------------------------ transitions

    public void update(String newTitle, String newDescription) {
        this.title = newTitle;
        this.description = newDescription;
    }

    public void reorder(int newSortOrder) {
        this.sortOrder = (short) newSortOrder;
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public int getSortOrder() {
        return sortOrder;
    }

    public String getTitle() {
        return title;
    }

    public String getDescription() {
        return description;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    @Override
    public String toString() {
        return "RuleEntity[id=%s, communityId=%s, sortOrder=%d]".formatted(id, communityId, sortOrder);
    }
}
