package com.nexora.communities.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * An announcement from a community's moderators.
 *
 * <p>Separate from a post rather than modelled as a pinned one, because the two have different lifecycles: an
 * announcement is prominent until a date and is never fanned out or scored, while a post is ranked in
 * somebody's feed. Collapsing them gives you either announcements that scroll away or posts that cannot be
 * ranked.
 *
 * <p>This is also what makes a community with no posts still useful today. Posting into a community is not
 * wired yet ({@link com.nexora.communities.api.CommunityAccess}), and announcements are real, moderator-owned
 * content that works without it.
 */
@Entity
@Table(name = "communities_announcement")
public class AnnouncementEntity {

    public static final int BODY_MAX = 2000;

    /**
     * How many announcements one community may hold.
     *
     * <p>Announcements are prominent by construction, so an unbounded list of them is a feed with no ranking
     * and no way to leave. The cap forces a moderator to remove one before adding another, which is the same
     * decision a reader would want them to make.
     */
    public static final int MAX_PER_COMMUNITY = 20;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "community_id", nullable = false, updatable = false)
    private UUID communityId;

    /**
     * Optional link to a fuller post.
     *
     * <p>Null for every announcement today, because posting into a community is not wired. The column exists in
     * {@code V1009} for that integration, and nothing reads it as though it were populated.
     */
    @Column(name = "post_id")
    private UUID postId;

    /** Plain text. Never HTML, for the same reason a post body is not. */
    @Column(name = "body", nullable = false, length = BODY_MAX)
    private String body;

    @Column(name = "created_by", nullable = false, updatable = false)
    private UUID createdBy;

    /** Null means it stays prominent until a moderator removes it. */
    @Column(name = "pinned_until")
    private Instant pinnedUntil;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected AnnouncementEntity() {
        // JPA
    }

    private AnnouncementEntity(UUID id, UUID communityId, String body, UUID createdBy,
                               Instant pinnedUntil, Instant createdAt) {
        this.id = id;
        this.communityId = communityId;
        this.body = body;
        this.createdBy = createdBy;
        this.pinnedUntil = pinnedUntil;
        this.createdAt = createdAt;
    }

    public static AnnouncementEntity of(UUID id, UUID communityId, String body, UUID createdBy,
                                        Instant pinnedUntil, Instant now) {
        return new AnnouncementEntity(id, communityId, body, createdBy, pinnedUntil, now);
    }

    // ------------------------------------------------------------------ transitions

    public void edit(String newBody, Instant newPinnedUntil) {
        this.body = newBody;
        this.pinnedUntil = newPinnedUntil;
    }

    // ------------------------------------------------------------------ queries

    /** Whether clients should still give this prominence at {@code now}. */
    public boolean isPinned(Instant now) {
        return pinnedUntil == null || pinnedUntil.isAfter(now);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public UUID getPostId() {
        return postId;
    }

    public String getBody() {
        return body;
    }

    public UUID getCreatedBy() {
        return createdBy;
    }

    public Instant getPinnedUntil() {
        return pinnedUntil;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the body: it is user-supplied text. */
    @Override
    public String toString() {
        return "AnnouncementEntity[id=%s, communityId=%s]".formatted(id, communityId);
    }
}
