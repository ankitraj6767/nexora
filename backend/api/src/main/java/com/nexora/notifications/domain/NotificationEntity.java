package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * One in-app notification.
 *
 * <h2>The primary key is (id, created_at), not id</h2>
 * Forced by partitioning: PostgreSQL requires the partition key in every unique constraint on a partitioned
 * table. It has a consequence worth stating, because it is easy to trip over — a lookup by id alone cannot use
 * the primary key and will scan every partition. Every read here is therefore scoped by recipient and time,
 * which is how the surface is used anyway.
 *
 * <h2>The payload carries ids and counts, never text</h2>
 * No post body, no comment body, no message content. Three reasons, and the third is the one that bites:
 * notification rows outlive the content they describe, they are copied into push payloads and logs, and a
 * body captured at create time would still say what a since-edited or since-deleted post used to say. Storing
 * ids means rendering re-reads the content through the privacy gate, so a post that went private between
 * notification and render is not leaked by the notification.
 */
@Entity
@Table(name = "notifications_notification")
@IdClass(NotificationEntity.Key.class)
public class NotificationEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    /**
     * Part of the key because it is the partition key.
     *
     * <p>Also the sort key for every read, which is why it is safe to have it here rather than as a surrogate.
     */
    @Id
    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "recipient_id", nullable = false, updatable = false)
    private UUID recipientId;

    @Enumerated(EnumType.STRING)
    @Column(name = "category", nullable = false, length = 32, updatable = false)
    private NotificationCategory category;

    /**
     * Who caused it, or {@code null} for a system notification.
     *
     * <p>Null is meaningful rather than missing data. A user asking "who did this" about a security alert
     * deserves an honest "this was us", not a fabricated actor.
     */
    @Column(name = "actor_id", updatable = false)
    private UUID actorId;

    /** Set when this notification is represented by a group row instead of standing alone. */
    @Column(name = "group_id")
    private UUID groupId;

    @Column(name = "target_type", length = 24, updatable = false)
    private String targetType;

    @Column(name = "target_id", updatable = false)
    private UUID targetId;

    /** Ids and counts only. See the class comment. */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "payload", columnDefinition = "jsonb", updatable = false)
    private String payload;

    @Column(name = "read_at")
    private Instant readAt;

    /**
     * When the recipient actually opened it, as distinct from having it marked read.
     *
     * <p>Separate from {@code readAt} because "the tray was opened so everything is read" and "this person
     * tapped this notification" are different facts, and only the second says anything about whether the
     * notification was useful.
     */
    @Column(name = "opened_at")
    private Instant openedAt;

    protected NotificationEntity() {
        // JPA
    }

    public NotificationEntity(UUID id, UUID recipientId, NotificationCategory category, UUID actorId,
                              String targetType, UUID targetId, String payload, Instant createdAt) {
        this.id = id;
        this.recipientId = recipientId;
        this.category = category;
        this.actorId = actorId;
        this.targetType = targetType;
        this.targetId = targetId;
        this.payload = payload;
        this.createdAt = createdAt;
    }

    /** Idempotent: re-marking an already-read notification does not move the timestamp. */
    public void markRead(Instant at) {
        if (this.readAt == null) {
            this.readAt = at;
        }
    }

    /** Opening implies reading, so this sets both. */
    public void markOpened(Instant at) {
        markRead(at);
        if (this.openedAt == null) {
            this.openedAt = at;
        }
    }

    public void attachToGroup(UUID groupId) {
        this.groupId = groupId;
    }

    public boolean isRead() {
        return readAt != null;
    }

    public UUID getId() {
        return id;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public UUID getRecipientId() {
        return recipientId;
    }

    public NotificationCategory getCategory() {
        return category;
    }

    public UUID getActorId() {
        return actorId;
    }

    public UUID getGroupId() {
        return groupId;
    }

    public String getTargetType() {
        return targetType;
    }

    public UUID getTargetId() {
        return targetId;
    }

    public String getPayload() {
        return payload;
    }

    public Instant getReadAt() {
        return readAt;
    }

    public Instant getOpenedAt() {
        return openedAt;
    }

    /** Composite key, mandated by the partition key. */
    public static class Key implements Serializable {

        private UUID id;
        private Instant createdAt;

        public Key() {
        }

        public Key(UUID id, Instant createdAt) {
            this.id = id;
            this.createdAt = createdAt;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(id, key.id) && Objects.equals(createdAt, key.createdAt);
        }

        @Override
        public int hashCode() {
            return Objects.hash(id, createdAt);
        }
    }
}
