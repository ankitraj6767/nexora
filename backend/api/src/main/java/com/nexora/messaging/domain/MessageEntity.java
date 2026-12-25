package com.nexora.messaging.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Duration;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * One message.
 *
 * <p><b>Not end-to-end encrypted.</b> The body is stored as plain text and is readable by anyone with database
 * access. Encryption in transit (TLS) and at rest (storage-layer) are real and are not E2EE. See
 * {@code docs/security/PRIVACY_MODEL.md#messaging}. Nothing in this class, the API, or any product string may
 * imply otherwise — claiming encryption we do not have is the one lie in a messaging product that can get
 * somebody hurt.
 *
 * <h2>The primary key is {@code (id, conversation_id)}</h2>
 * Forced by {@code PARTITION BY HASH (conversation_id)}: PostgreSQL requires the partition key in every unique
 * constraint on a partitioned table. The consequence is easy to trip over and expensive when you do — a lookup
 * by {@code id} alone cannot prune to a partition and probes all sixteen. Every read on a hot path is therefore
 * scoped by {@code conversationId}, which is also how the product reads messages anyway. The one exception is
 * {@code MessageAccess.resolveForReader}, used by the rare human-initiated report path and documented there.
 *
 * <h2>Two kinds of delete, and only one of them is a delete</h2>
 * {@code SELF} hides the message from one participant and is stored per-user, not here — this column records
 * only {@code EVERYONE}. An unsend sets {@code deletedAt} and {@code deletedScope = EVERYONE} and <b>clears the
 * body</b>, because a soft delete that keeps the text is not an unsend, it is a promise we have not kept. The
 * row survives so the thread renders a tombstone and so a report filed before the unsend still has its
 * evidence.
 */
@Entity
@Table(name = "messaging_message")
@IdClass(MessageEntity.Key.class)
public class MessageEntity {

    public enum Kind {
        TEXT, IMAGE, VIDEO, AUDIO, DOCUMENT, GIF, STICKER, SYSTEM, STORY_REPLY;

        /** Whether this kind requires a media asset to be meaningful. */
        public boolean requiresMedia() {
            return this == IMAGE || this == VIDEO || this == AUDIO || this == DOCUMENT;
        }
    }

    public enum DeletedScope {
        SELF, EVERYONE
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    /** Part of the key because it is the partition key. See the class comment. */
    @Id
    @Column(name = "conversation_id", nullable = false, updatable = false)
    private UUID conversationId;

    @Column(name = "sender_id", nullable = false, updatable = false)
    private UUID senderId;

    @Column(name = "kind", nullable = false, length = 16)
    private String kind = Kind.TEXT.name();

    /** Plain text. Not end-to-end encrypted — see the class comment. Nulled by an unsend. */
    @Column(name = "body", length = 4000)
    private String body;

    @Column(name = "reply_to_message_id", updatable = false)
    private UUID replyToMessageId;

    @Column(name = "forwarded_from_message_id", updatable = false)
    private UUID forwardedFromMessageId;

    @Column(name = "media_asset_id")
    private UUID mediaAssetId;

    /**
     * The story a {@code STORY_REPLY} answers (V1058). A bare id — messaging never reads the story, so it cannot
     * leak one — and {@code updatable = false} because a reply cannot be re-pointed at a different story.
     */
    @Column(name = "story_id", updatable = false)
    private UUID storyId;

    /**
     * Client-generated correlation id, echoed on the realtime frame.
     *
     * <p>Lets an optimistic bubble reconcile with the server-assigned id instead of the sender seeing their own
     * message twice — once as the local echo and once as the delivered copy.
     */
    @Column(name = "client_id", length = 64, updatable = false)
    private String clientId;

    /** Digest of the normalized keyed send, not a copy of the request. Cleared when content changes. */
    @Column(name = "send_fingerprint", length = 64)
    private String sendFingerprint;

    @Column(name = "send_delivered", updatable = false)
    private Boolean sendDelivered;

    @Column(name = "send_request_id", updatable = false)
    private UUID sendRequestId;

    public void recordSendReceipt(String fingerprint, boolean delivered, UUID requestId) {
        this.sendFingerprint = fingerprint;
        this.sendDelivered = delivered;
        this.sendRequestId = requestId;
    }

    public String getSendFingerprint() { return sendFingerprint; }
    public Boolean getSendDelivered() { return sendDelivered; }
    public UUID getSendRequestId() { return sendRequestId; }

    /** 64-bit SimHash for cross-recipient duplicate detection (T-17). A signal only; never a refusal. */
    @Column(name = "simhash")
    private Long simhash;

    @Column(name = "reaction_count", nullable = false)
    private int reactionCount;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "edited_at")
    private Instant editedAt;

    @Column(name = "deleted_at")
    private Instant deletedAt;

    @Column(name = "deleted_scope", length = 16)
    private String deletedScope;

    protected MessageEntity() {
        // JPA
    }

    private MessageEntity(UUID id, UUID conversationId, UUID senderId, Kind kind, String body,
                          UUID replyToMessageId, UUID mediaAssetId, String clientId, Long simhash,
                          Instant createdAt) {
        this.id = id;
        this.conversationId = conversationId;
        this.senderId = senderId;
        this.kind = kind.name();
        this.body = body;
        this.replyToMessageId = replyToMessageId;
        this.mediaAssetId = mediaAssetId;
        this.clientId = clientId;
        this.simhash = simhash;
        this.createdAt = createdAt;
    }

    public static MessageEntity of(UUID id, UUID conversationId, UUID senderId, Kind kind, String body,
                                   UUID replyToMessageId, UUID mediaAssetId, String clientId,
                                   Long simhash, Instant now) {
        return new MessageEntity(id, conversationId, senderId, kind, body, replyToMessageId,
                mediaAssetId, clientId, simhash, now);
    }

    /**
     * A message forwarded from another message.
     *
     * <p>A separate factory because {@code forwarded_from_message_id} is {@code updatable = false} and must be set
     * at construction. The column existed since {@code V1007} and nothing wrote it. It records the immediate
     * source, not the root of a chain: that is what the forwarder actually saw, and walking a chain would reach
     * into conversations the forwarder is not in.
     */
    public static MessageEntity forwarded(UUID id, UUID conversationId, UUID senderId, Kind kind, String body,
                                          UUID mediaAssetId, UUID forwardedFromMessageId, Long simhash,
                                          Instant now) {
        MessageEntity message = new MessageEntity(id, conversationId, senderId, kind, body, null, mediaAssetId,
                null, simhash, now);
        message.forwardedFromMessageId = forwardedFromMessageId;
        return message;
    }

    /**
     * A reply to somebody's story, sent into the direct conversation with its author.
     *
     * <p>Kind {@code STORY_REPLY}, which {@code messaging_message_kind_valid} has allowed since V1007 and nothing
     * wrote until {@code POST /stories/{id}/replies}. Text only: a story reply is a line typed under a frame.
     */
    public static MessageEntity storyReply(UUID id, UUID conversationId, UUID senderId, String body,
                                           UUID storyId, String clientId, Long simhash, Instant now) {
        MessageEntity message = new MessageEntity(id, conversationId, senderId, Kind.STORY_REPLY, body, null,
                null, clientId, simhash, now);
        message.storyId = storyId;
        return message;
    }

    /**
     * A system message: "Ankit added Priya", "Priya left".
     *
     * <p>Stored as a message rather than rendered from membership history, because it has to appear in the right
     * place in the thread and membership rows carry no ordering relative to messages. Sender is the actor who
     * caused it, so a system message about a removal is attributable.
     */
    public static MessageEntity system(UUID id, UUID conversationId, UUID actorId, String body,
                                       Instant now) {
        return new MessageEntity(id, conversationId, actorId, Kind.SYSTEM, body, null, null, null,
                null, now);
    }

    // ------------------------------------------------------------------ transitions

    public void edit(String newBody, Instant now) {
        this.body = newBody;
        this.editedAt = now;
        this.sendFingerprint = null;
    }

    /**
     * Unsends for everyone.
     *
     * <p>Clears the body and the media pointer. Keeping either would mean "delete for everyone" left the content
     * one query away from anybody with database access, which is not what the button says. The row itself stays
     * so the thread can render a tombstone in the right position.
     *
     * <p>Idempotent: unsending twice is a no-op rather than moving the timestamp, because a retried request
     * must not make the deletion look more recent than it was.
     */
    public void deleteForEveryone(Instant now) {
        if (this.deletedAt == null) {
            this.deletedAt = now;
            this.deletedScope = DeletedScope.EVERYONE.name();
            this.body = null;
            this.mediaAssetId = null;
            this.sendFingerprint = null;
        }
    }

    public void adjustReactionCount(int delta) {
        this.reactionCount = Math.max(0, this.reactionCount + delta);
    }

    // ------------------------------------------------------------------ queries

    public boolean isDeletedForEveryone() {
        return deletedAt != null && DeletedScope.EVERYONE.name().equals(deletedScope);
    }

    /**
     * Whether this message is still inside its sender's unsend window.
     *
     * <p>A window rather than forever, because a message somebody has already read and replied to cannot
     * meaningfully be withdrawn, and letting a sender rewrite a week-old conversation is a way to make somebody
     * doubt what they remember.
     */
    public boolean withinDeleteWindow(Instant now, Duration window) {
        return createdAt.plus(window).isAfter(now);
    }

    public boolean isSystem() {
        return Kind.SYSTEM.name().equals(kind);
    }

    /**
     * Whether a member who joined at {@code joinedAt} may read this message.
     *
     * <p>Messages predating a member's join are not theirs to read. Enforced here as well as in the query bound
     * because the two protect against different mistakes: the query keeps the page cheap, this keeps a caller
     * who fetched by id from serving it.
     */
    public boolean isVisibleToMemberJoinedAt(Instant joinedAt) {
        return joinedAt == null || !createdAt.isBefore(joinedAt);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getConversationId() {
        return conversationId;
    }

    public UUID getSenderId() {
        return senderId;
    }

    public Kind getKind() {
        return Kind.valueOf(kind);
    }

    public String getBody() {
        return body;
    }

    public UUID getReplyToMessageId() {
        return replyToMessageId;
    }

    public UUID getStoryId() {
        return storyId;
    }

    public UUID getForwardedFromMessageId() {
        return forwardedFromMessageId;
    }

    public UUID getMediaAssetId() {
        return mediaAssetId;
    }

    public String getClientId() {
        return clientId;
    }

    public Long getSimhash() {
        return simhash;
    }

    public int getReactionCount() {
        return reactionCount;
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

    /** Never prints the body. This is a message; the body is the most sensitive text we hold. */
    @Override
    public String toString() {
        return "MessageEntity[id=%s, conversationId=%s, kind=%s, bodyLength=%d, deleted=%s]"
                .formatted(id, conversationId, kind, body == null ? 0 : body.length(),
                        deletedAt != null);
    }

    /** Composite key, mandated by the partition key. */
    public static class Key implements Serializable {

        private UUID id;
        private UUID conversationId;

        public Key() {
        }

        public Key(UUID id, UUID conversationId) {
            this.id = id;
            this.conversationId = conversationId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(id, key.id) && Objects.equals(conversationId, key.conversationId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(id, conversationId);
        }
    }
}
