package com.nexora.comments.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * A comment.
 *
 * <h2>{@code HELD} is visible to its author, and says so</h2>
 * A comment caught by the post author's controls is held for review. The person who wrote it can see it,
 * labelled as awaiting approval. The alternative — accepting it and showing it only to its author without
 * saying so — is "shadow banning", and it is worse than a refusal in both directions: the commenter wastes
 * effort on an audience of one, and the platform has quietly lied to them.
 *
 * <h2>Depth is capped at 3 and the root is denormalised</h2>
 * {@code rootCommentId} lets an entire thread load with one indexed scan instead of a recursive walk. The
 * depth cap is a product decision as much as a technical one: past three levels a thread is unreadable on a
 * phone, and unbounded nesting is a reliable way to build a comment tree nobody can moderate.
 */
@Entity
@Table(name = "comments_comment")
public class CommentEntity {

    public enum State {
        /** Visible to everyone who can see the post. */
        PUBLISHED,
        /** Caught by the author's controls. Visible to its own author, labelled as pending. */
        HELD,
        /** Hidden by the post author. Visible to its own author, who is not told it was hidden. */
        HIDDEN
    }

    /**
     * Why a {@code HELD} comment is held (V1054 {@code held_reason}).
     *
     * <p>{@link #RESTRICTED} and {@link #LIMITED} are <b>silent</b>: the commenter's own view renders the comment
     * as published, because a "pending review" label would tell them the post author restricted or limited them —
     * the one thing those controls must never do. {@link #CONTROLS} is the post author's standing hold-for-review
     * and keyword policy, which the commenter is told about as before.
     */
    public enum HeldReason {
        CONTROLS(false), RESTRICTED(true), LIMITED(true);

        private final boolean silent;

        HeldReason(boolean silent) {
            this.silent = silent;
        }

        public boolean silent() {
            return silent;
        }
    }

    public static final int MAX_DEPTH = 3;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "post_id", nullable = false, updatable = false)
    private UUID postId;

    @Column(name = "author_id", nullable = false, updatable = false)
    private UUID authorId;

    @Column(name = "parent_comment_id", updatable = false)
    private UUID parentCommentId;

    @Column(name = "root_comment_id", updatable = false)
    private UUID rootCommentId;

    @Column(name = "depth", nullable = false, updatable = false)
    private short depth;

    /** The exact own GIF claimed on creation; this reference is not editable. */
    @Column(name = "gif_media_id", updatable = false)
    private UUID gifMediaId;

    @Column(name = "body", nullable = false, length = 2000)
    private String body;

    @Column(name = "reaction_count", nullable = false)
    private int reactionCount;

    @Column(name = "reply_count", nullable = false)
    private int replyCount;

    @Column(name = "state", nullable = false, length = 16)
    private String state = State.PUBLISHED.name();

    /** Null unless {@code HELD}; a null on a held row predates V1054 and reads as {@code CONTROLS}. */
    @Column(name = "held_reason", length = 16)
    private String heldReason;

    @Column(name = "hidden_at")
    private Instant hiddenAt;

    @Column(name = "pinned_at")
    private Instant pinnedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    @Column(name = "edited_at")
    private Instant editedAt;

    @Column(name = "deleted_at")
    private Instant deletedAt;

    protected CommentEntity() {
        // JPA
    }

    private CommentEntity(UUID id, UUID postId, UUID authorId, UUID parentCommentId,
                          UUID rootCommentId, short depth, String body, State state,
                          Instant createdAt) {
        this.id = id;
        this.postId = postId;
        this.authorId = authorId;
        this.parentCommentId = parentCommentId;
        this.rootCommentId = rootCommentId;
        this.depth = depth;
        this.body = body;
        this.state = state.name();
        this.createdAt = createdAt;
        if (state == State.HELD) {
            this.heldReason = HeldReason.CONTROLS.name();
        }
    }

    /** A top-level comment held for {@code reason}, or published when {@code reason} is null. */
    public static CommentEntity topLevel(UUID id, UUID postId, UUID authorId, String body,
                                         HeldReason reason, Instant now) {
        CommentEntity comment = topLevel(id, postId, authorId, body,
                reason == null ? State.PUBLISHED : State.HELD, now);
        comment.heldReason = reason == null ? null : reason.name();
        return comment;
    }

    /** A reply held for {@code reason}, or published when {@code reason} is null. */
    public static CommentEntity reply(UUID id, CommentEntity parent, UUID authorId, String body,
                                      HeldReason reason, Instant now) {
        CommentEntity comment = reply(id, parent, authorId, body,
                reason == null ? State.PUBLISHED : State.HELD, now);
        comment.heldReason = reason == null ? null : reason.name();
        return comment;
    }

    /** A top-level comment. */
    public static CommentEntity topLevel(UUID id, UUID postId, UUID authorId, String body,
                                         State state, Instant now) {
        return new CommentEntity(id, postId, authorId, null, null, (short) 0, body, state, now);
    }

    /**
     * A reply.
     *
     * <p>The root is the parent's root, or the parent itself when the parent is top level — which is what
     * keeps every comment in one thread pointing at the same row and makes the thread a single indexed scan.
     */
    public static CommentEntity reply(UUID id, CommentEntity parent, UUID authorId, String body,
                                      State state, Instant now) {
        UUID root = parent.rootCommentId != null ? parent.rootCommentId : parent.id;
        return new CommentEntity(id, parent.postId, authorId, parent.id, root,
                (short) (parent.depth + 1), body, state, now);
    }

    void attachClaimedGif(UUID assetId) {
        if (gifMediaId != null) throw new IllegalStateException("A comment's GIF is immutable");
        gifMediaId = java.util.Objects.requireNonNull(assetId);
    }

    public UUID getGifMediaId() {
        return gifMediaId;
    }

    // ------------------------------------------------------------------ transitions

    public void edit(String newBody, Instant now) {
        this.body = newBody;
        this.editedAt = now;
    }

    /** Approves a held comment. */
    public void approve() {
        if (State.HELD.name().equals(state)) {
            this.state = State.PUBLISHED.name();
            this.heldReason = null;
        }
    }

    /**
     * Puts a published comment back into review.
     *
     * <p>For an edit that trips the post author's hold policy. {@code HELD} rather than {@code HIDDEN}, and the
     * distinction is not cosmetic: {@code HIDDEN} is the post author's deliberate act and has no way back except
     * {@code unhide}, while {@code HELD} is the state the approval queue reads and the author can approve out of.
     * Sending a re-screened edit to {@code HIDDEN} would silently make it unrecoverable through the surface built
     * for exactly this.
     *
     * <p>Leaves {@code hiddenAt} alone, because nobody hid this.
     */
    public void hold() {
        hold(HeldReason.CONTROLS);
    }

    /** As {@link #hold()}, recording why. */
    public void hold(HeldReason reason) {
        this.state = State.HELD.name();
        this.heldReason = (reason == null ? HeldReason.CONTROLS : reason).name();
    }

    /** Why this comment is held, or null when it is not. */
    public HeldReason getHeldReason() {
        if (!State.HELD.name().equals(state)) {
            return null;
        }
        return heldReason == null ? HeldReason.CONTROLS : HeldReason.valueOf(heldReason);
    }

    /** A held comment its author must not be able to tell is held. */
    public boolean isSilentlyHeld() {
        HeldReason reason = getHeldReason();
        return reason != null && reason.silent();
    }

    /**
     * Hides a comment.
     *
     * <p>The commenter is not told, and still sees their own comment. That silence is the point: a person who
     * knows they were hidden escalates, and the control exists to end an interaction rather than start one.
     */
    public void hide(Instant now) {
        this.state = State.HIDDEN.name();
        this.heldReason = null;
        this.hiddenAt = now;
    }

    public void unhide() {
        this.state = State.PUBLISHED.name();
        this.heldReason = null;
        this.hiddenAt = null;
    }

    public void pin(Instant now) {
        this.pinnedAt = now;
    }

    public void unpin() {
        this.pinnedAt = null;
    }

    public void softDelete(Instant now) {
        if (this.deletedAt == null) {
            this.deletedAt = now;
        }
    }

    public void adjustReplyCount(int delta) {
        this.replyCount = Math.max(0, this.replyCount + delta);
    }

    public boolean withinEditWindow(Instant now, Duration window) {
        return createdAt.plus(window).isAfter(now);
    }

    public boolean isDeleted() {
        return deletedAt != null;
    }

    public boolean isPublished() {
        return State.PUBLISHED.name().equals(state);
    }

    /**
     * Whether this comment is visible to a given viewer, given they can see the post.
     *
     * <p>{@code HELD} and {@code HIDDEN} are visible only to their own author. Everything else about comment
     * visibility follows the post's, which the caller has already established.
     */
    public boolean isVisibleTo(UUID viewerId) {
        if (isDeleted()) {
            return false;
        }
        if (isPublished()) {
            return true;
        }
        return viewerId != null && viewerId.equals(authorId);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getPostId() {
        return postId;
    }

    public UUID getAuthorId() {
        return authorId;
    }

    public UUID getParentCommentId() {
        return parentCommentId;
    }

    public UUID getRootCommentId() {
        return rootCommentId;
    }

    public short getDepth() {
        return depth;
    }

    public String getBody() {
        return body;
    }

    public int getReactionCount() {
        return reactionCount;
    }

    public int getReplyCount() {
        return replyCount;
    }

    public State getState() {
        return State.valueOf(state);
    }

    public Instant getHiddenAt() {
        return hiddenAt;
    }

    public Instant getPinnedAt() {
        return pinnedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getEditedAt() {
        return editedAt;
    }

    public Instant getDeletedAt() {
        return deletedAt;
    }

    /** Never prints the body. */
    @Override
    public String toString() {
        return "CommentEntity[id=%s, postId=%s, depth=%d, state=%s]"
                .formatted(id, postId, depth, state);
    }
}
