package com.nexora.messaging.domain;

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
 * Membership of a conversation.
 *
 * <h2>This row is the <em>only</em> thing that grants access</h2>
 * There is no admin override and no staff role that can read a conversation by virtue of holding a role — the
 * one path to message content for staff is a report's fixed evidence window
 * ({@code MODERATION_SYSTEM.md} §11.2). Every read and write in the module resolves an active participant row
 * first, and a caller without one gets {@code CONVERSATION_NOT_FOUND} rather than {@code FORBIDDEN}, because
 * whether a conversation exists is private to the people in it.
 *
 * <h2>Leaving sets {@link #leftAt}; it does not delete the row</h2>
 * Two reasons, and the second is the one that matters. History stays attributable — a group can still show who
 * said what after somebody leaves. And a member who left cannot silently rejoin an evidence window: if the row
 * were deleted, re-adding them would produce a fresh {@code joined_at} and nothing would record that they had
 * been present during the period a report covers.
 *
 * <p>So the inbox query filters {@code left_at IS NULL} (the partial index is built on exactly that), and
 * re-adding a former member clears the timestamp rather than inserting.
 */
@Entity
@org.hibernate.annotations.DynamicUpdate
@Table(name = "messaging_participant")
@IdClass(ParticipantEntity.Key.class)
public class ParticipantEntity {

    public enum Role {
        MEMBER, ADMIN
    }

    /**
     * How much this member wants to hear.
     *
     * <p>Per conversation, distinct from the account-level notification preferences: muting one noisy group is
     * a different decision from turning message notifications off, and collapsing them would force a user to
     * choose between one group and all of them.
     */
    public enum NotificationLevel {
        ALL, MENTIONS, NONE
    }

    @Id
    @Column(name = "conversation_id", nullable = false, updatable = false)
    private UUID conversationId;

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "role", nullable = false, length = 16)
    private String role = Role.MEMBER.name();

    @Column(name = "joined_at", nullable = false)
    private Instant joinedAt;

    @Column(name = "left_at")
    private Instant leftAt;

    @Column(name = "last_read_message_id")
    private UUID lastReadMessageId;

    @Column(name = "last_read_at")
    private Instant lastReadAt;

    @Column(name = "muted_until")
    private Instant mutedUntil;

    @Column(name = "notification_level", nullable = false, length = 16)
    private String notificationLevel = NotificationLevel.ALL.name();

    protected ParticipantEntity() {
        // JPA
    }

    private ParticipantEntity(UUID conversationId, UUID userId, Role role, Instant joinedAt) {
        this.conversationId = conversationId;
        this.userId = userId;
        this.role = role.name();
        this.joinedAt = joinedAt;
    }

    public static ParticipantEntity member(UUID conversationId, UUID userId, Instant now) {
        return new ParticipantEntity(conversationId, userId, Role.MEMBER, now);
    }

    /** The group creator, and anyone they promote. */
    public static ParticipantEntity admin(UUID conversationId, UUID userId, Instant now) {
        return new ParticipantEntity(conversationId, userId, Role.ADMIN, now);
    }

    // ------------------------------------------------------------------ transitions

    public void leave(Instant now) {
        if (this.leftAt == null) {
            this.leftAt = now;
        }
    }

    /**
     * Re-admits a former member.
     *
     * <p>Moves {@code joinedAt} forward, which is what stops a re-added member from reading the messages sent
     * while they were away: history reads are bounded below by {@code joinedAt}. Without that, removing
     * somebody and re-adding them would be a way to grant retrospective access to a conversation they were
     * deliberately excluded from.
     */
    public void rejoin(Instant now) {
        this.leftAt = null;
        this.joinedAt = now;
        // A new membership starts as a member; any admin role must be granted again explicitly.
        this.role = Role.MEMBER.name();
        this.lastReadMessageId = null;
        this.lastReadAt = null;
    }

    public void promote() {
        this.role = Role.ADMIN.name();
    }

    public void demote() {
        this.role = Role.MEMBER.name();
    }

    /**
     * Advances the read marker.
     *
     * <p>Monotonic in time. A client that reports reading an older message after a newer one — which happens
     * whenever two devices are open — must not move the marker backwards, because that would resurrect a badge
     * the user has already cleared on the other device.
     */
    public void markRead(UUID messageId, Instant at) {
        if (this.lastReadAt == null || at.isAfter(this.lastReadAt)) {
            this.lastReadAt = at;
            this.lastReadMessageId = messageId;
        }
    }

    /** {@code until == null} unmutes. */
    public void mute(Instant until) {
        this.mutedUntil = until;
    }

    public void setNotificationLevel(NotificationLevel level) {
        this.notificationLevel = level.name();
    }

    // ------------------------------------------------------------------ queries

    public boolean isActive() {
        return leftAt == null;
    }

    public boolean isAdmin() {
        return Role.ADMIN.name().equals(role);
    }

    public boolean isMuted(Instant now) {
        return mutedUntil != null && mutedUntil.isAfter(now);
    }

    /**
     * Whether a message of this kind should reach this member as a notification.
     *
     * <p>{@code MENTIONS} currently behaves as {@code NONE} for messages, because message-level mention parsing
     * does not exist yet. Stated rather than silently treated as {@code ALL}: a member who asked for mentions
     * only and receives everything has been ignored, which is worse than receiving nothing they did not ask for.
     */
    public boolean wantsNotification(Instant now, boolean mentioned) {
        if (isMuted(now)) {
            return false;
        }
        return switch (getNotificationLevel()) {
            case ALL -> true;
            case MENTIONS -> mentioned;
            case NONE -> false;
        };
    }

    // ------------------------------------------------------------------ accessors

    public UUID getConversationId() {
        return conversationId;
    }

    public UUID getUserId() {
        return userId;
    }

    public Role getRole() {
        return Role.valueOf(role);
    }

    public Instant getJoinedAt() {
        return joinedAt;
    }

    public Instant getLeftAt() {
        return leftAt;
    }

    public UUID getLastReadMessageId() {
        return lastReadMessageId;
    }

    public Instant getLastReadAt() {
        return lastReadAt;
    }

    public Instant getMutedUntil() {
        return mutedUntil;
    }

    public NotificationLevel getNotificationLevel() {
        return NotificationLevel.valueOf(notificationLevel);
    }

    @Override
    public String toString() {
        return "ParticipantEntity[conversationId=%s, userId=%s, role=%s, active=%s]"
                .formatted(conversationId, userId, role, isActive());
    }

    /** Composite key. Matches {@code messaging_participant_pkey (conversation_id, user_id)}. */
    public static class Key implements Serializable {

        private UUID conversationId;
        private UUID userId;

        public Key() {
        }

        public Key(UUID conversationId, UUID userId) {
            this.conversationId = conversationId;
            this.userId = userId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(conversationId, key.conversationId)
                    && Objects.equals(userId, key.userId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(conversationId, userId);
        }
    }
}
