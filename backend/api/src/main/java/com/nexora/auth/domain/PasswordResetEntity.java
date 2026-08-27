package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A single-use password-reset token.
 *
 * <p>30-minute lifetime, one use, hash-only storage. Unlike an OTP there is no attempt counter, because
 * there is nothing to guess: the token is 256 bits of randomness delivered out of band, so the only
 * attack is obtaining the email itself.
 *
 * <p>{@code requestedIp} is recorded so that a burst of resets against one account from one source is
 * visible after the fact, which is the shape of an account-takeover attempt that failed
 * ({@code THREAT_MODEL.md} T-02).
 */
@Entity
@Table(name = "auth_password_reset")
public class PasswordResetEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "token_hash", nullable = false, updatable = false)
    private byte[] tokenHash;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "expires_at", nullable = false)
    private Instant expiresAt;

    @Column(name = "used_at")
    private Instant usedAt;

    @Column(name = "requested_ip", length = 45)
    private String requestedIp;

    protected PasswordResetEntity() {
        // JPA
    }

    public PasswordResetEntity(UUID id, UUID userId, byte[] tokenHash,
                               String requestedIp, Instant createdAt, Instant expiresAt) {
        this.id = id;
        this.userId = userId;
        this.tokenHash = tokenHash;
        this.requestedIp = requestedIp;
        this.createdAt = createdAt;
        this.expiresAt = expiresAt;
    }

    public boolean isUsable(Instant now) {
        return usedAt == null && expiresAt.isAfter(now);
    }

    public void consume(Instant now) {
        this.usedAt = now;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getUsedAt() {
        return usedAt;
    }

    /** Never prints the token hash or the IP. */
    @Override
    public String toString() {
        return "PasswordResetEntity[id=%s, userId=%s, used=%s]"
                .formatted(id, userId, usedAt != null);
    }
}
