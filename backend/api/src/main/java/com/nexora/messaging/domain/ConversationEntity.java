package com.nexora.messaging.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A conversation, direct or group.
 *
 * <h2>{@link #directKey} is what makes "message this person" idempotent</h2>
 * A canonical {@code min(uuid):max(uuid)} of the two participants, with a unique index on it. Without that,
 * two simultaneous taps on "Message" create two conversations between the same pair, and the user loses half
 * their history to a thread they will never open again — a data-loss bug that looks like a UI glitch and is
 * almost impossible to diagnose from a support ticket.
 *
 * <p>Canonical ordering rather than "smaller id first at the call site" because there are several call sites
 * (open a chat, send a first message, accept a request) and they must all compute the same string. The
 * ordering lives in {@link #directKeyFor} and nowhere else.
 *
 * <h2>The denormalised tail</h2>
 * {@code lastMessageAt}, {@code lastMessageId} and {@code messageCount} exist so the inbox can be ordered and
 * previewed without touching {@code messaging_message}, which is partitioned 16 ways — an inbox of 30
 * conversations would otherwise be 30 queries that each prune to one partition, or one query that prunes to
 * none. They are maintained inside the send transaction, so they cannot drift from the messages themselves
 * without a rollback having occurred.
 */
@Entity
@org.hibernate.annotations.DynamicUpdate
@Table(name = "messaging_conversation")
public class ConversationEntity {

    public enum Type {
        DIRECT, GROUP
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "type", nullable = false, length = 16, updatable = false)
    private String type;

    @Column(name = "title", length = 120)
    private String title;

    @Column(name = "avatar_media_id")
    private UUID avatarMediaId;

    @Column(name = "created_by", nullable = false, updatable = false)
    private UUID createdBy;

    /** Null for a group. The check constraint enforces the biconditional with {@code type}. */
    @Column(name = "direct_key", length = 80, updatable = false)
    private String directKey;

    @Column(name = "last_message_at")
    private Instant lastMessageAt;

    @Column(name = "last_message_id")
    private UUID lastMessageId;

    @Column(name = "message_count", nullable = false)
    private int messageCount;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Maintained by the {@code messaging_conversation_touch} trigger, never by us. */
    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    protected ConversationEntity() {
        // JPA
    }

    private ConversationEntity(UUID id, Type type, String title, UUID createdBy, String directKey,
                               Instant createdAt) {
        this.id = id;
        this.type = type.name();
        this.title = title;
        this.createdBy = createdBy;
        this.directKey = directKey;
        this.createdAt = createdAt;
    }

    /** A one-to-one conversation. The key is canonical, so either participant creating it collides. */
    public static ConversationEntity direct(UUID id, UUID participantA, UUID participantB,
                                            UUID createdBy, Instant now) {
        return new ConversationEntity(id, Type.DIRECT, null, createdBy,
                directKeyFor(participantA, participantB), now);
    }

    /** A group. Requires a title — the check constraint refuses a titleless group. */
    public static ConversationEntity group(UUID id, String title, UUID createdBy, Instant now) {
        return new ConversationEntity(id, Type.GROUP, title, createdBy, null, now);
    }

    /**
     * The canonical pair key.
     *
     * <p>Compared with {@link UUID#compareTo}, whose ordering is signed-64-bit on each half and therefore
     * <em>not</em> the same as lexicographic string order. Which one is used does not matter — only that one
     * of them is used everywhere. This is the single definition; nothing else may build this string.
     */
    public static String directKeyFor(UUID a, UUID b) {
        if (a == null || b == null) {
            throw new IllegalArgumentException("a direct conversation needs two participants");
        }
        return a.compareTo(b) <= 0 ? a + ":" + b : b + ":" + a;
    }

    // ------------------------------------------------------------------ transitions

    /**
     * Records a newly sent message as the conversation's tail.
     *
     * <p>Monotonic in time: an out-of-order arrival (a retry that commits after a later message) does not move
     * the tail backwards, because doing so would reorder the inbox and make the preview disagree with the
     * newest message in the thread.
     */
    public void recordMessage(UUID messageId, Instant sentAt) {
        this.messageCount = this.messageCount + 1;
        if (this.lastMessageAt == null || sentAt.isAfter(this.lastMessageAt)
                || (sentAt.equals(this.lastMessageAt) && laterId(messageId, this.lastMessageId))) {
            this.lastMessageAt = sentAt;
            this.lastMessageId = messageId;
        }
    }

    private static boolean laterId(UUID candidate, UUID existing) {
        if (existing == null) return true;
        int high = Long.compareUnsigned(candidate.getMostSignificantBits(),existing.getMostSignificantBits());
        return high > 0 || (high == 0 && Long.compareUnsigned(candidate.getLeastSignificantBits(),existing.getLeastSignificantBits()) > 0);
    }

    /**
     * Clears the tail pointer when the last message is unsent.
     *
     * <p>Deliberately does not walk back to the previous message. Finding it means a query into the partitioned
     * table on the delete path, and the inbox renders a null tail as "no messages" which for the newest-message
     * slot is honest — the alternative, leaving the pointer on an unsent message, shows a tombstone as the
     * preview. {@code messageCount} is not decremented: it counts messages ever sent, which is what the spam
     * heuristics want.
     */
    public void clearTailIfLast(UUID messageId) {
        if (messageId.equals(this.lastMessageId)) {
            this.lastMessageId = null;
        }
    }

    public void rename(String newTitle) {
        this.title = newTitle;
    }

    public void setAvatarMediaId(UUID mediaId) {
        this.avatarMediaId = mediaId;
    }

    // ------------------------------------------------------------------ queries

    public boolean isGroup() {
        return Type.GROUP.name().equals(type);
    }

    public boolean isDirect() {
        return Type.DIRECT.name().equals(type);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public Type getType() {
        return Type.valueOf(type);
    }

    public String getTitle() {
        return title;
    }

    public UUID getAvatarMediaId() {
        return avatarMediaId;
    }

    public UUID getCreatedBy() {
        return createdBy;
    }

    public String getDirectKey() {
        return directKey;
    }

    public Instant getLastMessageAt() {
        return lastMessageAt;
    }

    public UUID getLastMessageId() {
        return lastMessageId;
    }

    public int getMessageCount() {
        return messageCount;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the title: a group title is user-supplied text. */
    @Override
    public String toString() {
        return "ConversationEntity[id=%s, type=%s, messageCount=%d]".formatted(id, type, messageCount);
    }
}
