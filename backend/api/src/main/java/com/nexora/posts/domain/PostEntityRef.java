package com.nexora.posts.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.util.UUID;

/**
 * A mention, hashtag or link inside a post body, stored as offsets.
 *
 * <p>Named {@code PostEntityRef} rather than {@code PostEntity} because the post itself already owns that
 * name; the table is {@code posts_entity}.
 *
 * <h2>Offsets are code points</h2>
 * {@code offsetStart} and {@code offsetEnd} index the body in Unicode code points, not UTF-16 units and
 * not bytes. Java strings are UTF-16, so producing these requires
 * {@code String.codePointCount}-style arithmetic rather than {@code indexOf} — which is more work at write
 * time and the only way a mention highlight lands correctly on a body containing emoji or Devanagari.
 *
 * <h2>{@code resolved} is not decoration</h2>
 * A mention whose handle did not resolve, or whose target's privacy settings decline mentions from this
 * author, stays {@code resolved = false} with a null {@code targetUserId}. Clients render it as plain text
 * and it generates no notification. That is how "who can mention me" is enforced without either dropping
 * the user's words or silently linking to someone who did not want to be linked.
 */
@Entity
@Table(name = "posts_entity")
public class PostEntityRef {

    public enum Kind {
        MENTION, HASHTAG, LINK, CASHTAG
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "post_id", nullable = false, updatable = false)
    private UUID postId;

    @Column(name = "kind", nullable = false, length = 16, updatable = false)
    private String kind;

    @Column(name = "offset_start", nullable = false)
    private int offsetStart;

    @Column(name = "offset_end", nullable = false)
    private int offsetEnd;

    @Column(name = "target_user_id")
    private UUID targetUserId;

    @Column(name = "hashtag", length = 100)
    private String hashtag;

    @Column(name = "url", length = 2048)
    private String url;

    @Column(name = "resolved", nullable = false)
    private boolean resolved;

    protected PostEntityRef() {
        // JPA
    }

    private PostEntityRef(UUID id, UUID postId, Kind kind, int offsetStart, int offsetEnd) {
        this.id = id;
        this.postId = postId;
        this.kind = kind.name();
        this.offsetStart = offsetStart;
        this.offsetEnd = offsetEnd;
    }

    /**
     * A mention.
     *
     * @param targetUserId null when the handle did not resolve or the mention was declined; the entity is
     *                     then unresolved and renders as plain text
     */
    public static PostEntityRef mention(UUID id, UUID postId, int start, int end, UUID targetUserId) {
        PostEntityRef entity = new PostEntityRef(id, postId, Kind.MENTION, start, end);
        entity.targetUserId = targetUserId;
        entity.resolved = targetUserId != null;
        return entity;
    }

    public static PostEntityRef hashtag(UUID id, UUID postId, int start, int end, String tag) {
        PostEntityRef entity = new PostEntityRef(id, postId, Kind.HASHTAG, start, end);
        entity.hashtag = tag;
        entity.resolved = true;
        return entity;
    }

    public static PostEntityRef link(UUID id, UUID postId, int start, int end, String url) {
        PostEntityRef entity = new PostEntityRef(id, postId, Kind.LINK, start, end);
        entity.url = url;
        entity.resolved = true;
        return entity;
    }

    public UUID getId() {
        return id;
    }

    public UUID getPostId() {
        return postId;
    }

    public Kind getKind() {
        return Kind.valueOf(kind);
    }

    public int getOffsetStart() {
        return offsetStart;
    }

    public int getOffsetEnd() {
        return offsetEnd;
    }

    public UUID getTargetUserId() {
        return targetUserId;
    }

    public String getHashtag() {
        return hashtag;
    }

    public String getUrl() {
        return url;
    }

    public boolean isResolved() {
        return resolved;
    }
}
