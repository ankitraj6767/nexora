package com.nexora.notifications.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * One attempt-tracked delivery of a notification over an external channel (push or email).
 *
 * <p>{@code SUPPRESSED} is distinct from {@code FAILED}: "we chose not to send because of your quiet hours" and
 * "we tried and the provider refused" are different answers to a support question, and the schema keeps them apart.
 */
@Entity
@Table(name = "notifications_delivery")
public class DeliveryEntity {

    public enum Channel { PUSH, EMAIL }

    public enum Status { PENDING, SENT, DELIVERED, FAILED, SUPPRESSED, DEAD_LETTERED }

    static final int MAX_ATTEMPTS = 5;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "notification_id", nullable = false, updatable = false)
    private UUID notificationId;

    @Column(name = "recipient_id", nullable = false, updatable = false)
    private UUID recipientId;

    @Column(name = "channel", nullable = false, length = 16, updatable = false)
    private String channel;

    @Column(name = "status", nullable = false, length = 16)
    private String status;

    @Column(name = "provider_ref", length = 200)
    private String providerRef;

    @Column(name = "error_code", length = 64)
    private String errorCode;

    @Column(name = "attempts", nullable = false)
    private short attempts;

    @Column(name = "next_attempt_at")
    private Instant nextAttemptAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "delivered_at")
    private Instant deliveredAt;

    protected DeliveryEntity() {
    }

    public static DeliveryEntity pending(UUID id, UUID notificationId, UUID recipientId, Channel channel,
                                         Instant now) {
        DeliveryEntity entity = new DeliveryEntity();
        entity.id = id;
        entity.notificationId = notificationId;
        entity.recipientId = recipientId;
        entity.channel = channel.name();
        entity.status = Status.PENDING.name();
        entity.nextAttemptAt = now;
        entity.createdAt = now;
        return entity;
    }

    /** Pushes the row out of the due window while one worker holds it, so another instance skips it. */
    void lease(Instant until) {
        this.nextAttemptAt = until;
    }

    void sent(String ref, Instant now) {
        this.status = Status.SENT.name();
        this.providerRef = ref == null ? null : ref.substring(0, Math.min(200, ref.length()));
        this.errorCode = null;
        this.deliveredAt = now;
        this.nextAttemptAt = null;
        this.attempts++;
    }

    void suppressed(String reason) {
        this.status = Status.SUPPRESSED.name();
        this.errorCode = reason;
        this.nextAttemptAt = null;
    }

    void failed(String code) {
        this.status = Status.FAILED.name();
        this.errorCode = truncate(code);
        this.nextAttemptAt = null;
        this.attempts++;
    }

    /** Transient failure: back off exponentially from 30s, and give up to the dead letter after the ceiling. */
    void retryLater(String code, Instant now) {
        this.attempts++;
        this.errorCode = truncate(code);
        if (attempts >= MAX_ATTEMPTS) {
            this.status = Status.DEAD_LETTERED.name();
            this.nextAttemptAt = null;
            return;
        }
        this.nextAttemptAt = now.plus(Duration.ofSeconds(30L << Math.min(attempts - 1, 6)));
    }

    private static String truncate(String code) {
        return code == null ? null : code.substring(0, Math.min(64, code.length()));
    }

    public UUID getId() {
        return id;
    }

    public UUID getNotificationId() {
        return notificationId;
    }

    public UUID getRecipientId() {
        return recipientId;
    }

    public Channel getChannel() {
        return Channel.valueOf(channel);
    }

    public String getStatus() {
        return status;
    }

    public String getErrorCode() {
        return errorCode;
    }

    public int getAttempts() {
        return attempts;
    }
}
