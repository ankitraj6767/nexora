package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A single-use MFA recovery code.
 *
 * <p>Ten are issued at enrolment and shown exactly once. Each is stored only as a SHA-256 digest, so the
 * set cannot be recovered from the database — losing them means regenerating, which invalidates the old
 * set. That is the correct trade: a recovery code that can be re-read from the server is a second
 * password, and the whole point is that it exists outside the system.
 *
 * <p>Codes are hashed rather than encrypted because verification only needs a comparison. And they are
 * hashed with plain SHA-256 rather than Argon2 because each is 60 bits of server-chosen randomness from a
 * 30-character alphabet — there is no dictionary and no user-chosen entropy to protect.
 */
@Entity
@Table(name = "auth_recovery_code")
public class RecoveryCodeEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "code_hash", nullable = false, updatable = false)
    private byte[] codeHash;

    @Column(name = "used_at")
    private Instant usedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected RecoveryCodeEntity() {
        // JPA
    }

    public RecoveryCodeEntity(UUID id, UUID userId, byte[] codeHash, Instant createdAt) {
        this.id = id;
        this.userId = userId;
        this.codeHash = codeHash;
        this.createdAt = createdAt;
    }

    public boolean isUnused() {
        return usedAt == null;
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

    public Instant getUsedAt() {
        return usedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    @Override
    public String toString() {
        return "RecoveryCodeEntity[id=%s, used=%s]".formatted(id, usedAt != null);
    }
}
