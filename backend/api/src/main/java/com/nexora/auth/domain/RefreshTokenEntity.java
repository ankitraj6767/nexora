package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One refresh token in a rotating family.
 *
 * <h2>Rotation with family reuse detection</h2>
 * Every refresh issues a new token and marks the old one used. All tokens descended from one login share
 * a {@code familyId}. Presenting a token that is <em>already used</em> means one of two things:
 *
 * <ul>
 *   <li>the token was stolen and the thief is replaying it, or</li>
 *   <li>a client raced two refreshes against each other.</li>
 * </ul>
 *
 * <p>We cannot tell which, so we treat it as the former and revoke the entire family — ending the
 * session on every device descended from that login ({@code THREAT_MODEL.md} T-03). A short
 * {@code refresh-reuse-leeway} window (10 s) covers the benign race, so a flaky network does not sign
 * people out. Outside that window, replay is treated as compromise, because a false positive costs one
 * re-login and a false negative costs an account.
 *
 * <h2>Only the hash is stored</h2>
 * {@code tokenHash} is {@code sha256(token)}. A database dump therefore yields no usable refresh tokens.
 * Plain SHA-256 with no salt is correct here and would be wrong for a password: the token is 256 bits of
 * server-generated randomness, so there is no dictionary to run.
 */
@Entity
@Table(name = "auth_refresh_token")
public class RefreshTokenEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "session_id", nullable = false, updatable = false)
    private UUID sessionId;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "family_id", nullable = false, updatable = false)
    private UUID familyId;

    @Column(name = "token_hash", nullable = false, updatable = false)
    private byte[] tokenHash;

    /**
     * Binds the token to the device that received it.
     *
     * <p>A refresh presented from a different device is refused even when the token is otherwise valid,
     * which turns a token exfiltrated from one device into something that cannot be used from another.
     */
    @Column(name = "device_id_hash")
    private byte[] deviceIdHash;

    @Column(name = "issued_at", nullable = false, updatable = false)
    private Instant issuedAt;

    @Column(name = "expires_at", nullable = false)
    private Instant expiresAt;

    @Column(name = "used_at")
    private Instant usedAt;

    @Column(name = "revoked_at")
    private Instant revokedAt;

    @Column(name = "revoke_reason", length = 64)
    private String revokeReason;

    @Column(name = "replaced_by")
    private UUID replacedBy;

    protected RefreshTokenEntity() {
        // JPA
    }

    private RefreshTokenEntity(UUID id, UUID sessionId, UUID userId, UUID familyId,
                               byte[] tokenHash, byte[] deviceIdHash,
                               Instant issuedAt, Instant expiresAt) {
        this.id = id;
        this.sessionId = sessionId;
        this.userId = userId;
        this.familyId = familyId;
        this.tokenHash = tokenHash;
        this.deviceIdHash = deviceIdHash;
        this.issuedAt = issuedAt;
        this.expiresAt = expiresAt;
    }

    /** The first token of a new family, minted at login. */
    public static RefreshTokenEntity firstOfFamily(UUID id, UUID sessionId, UUID userId,
                                                   byte[] tokenHash, byte[] deviceIdHash,
                                                   Instant issuedAt, Instant expiresAt) {
        return new RefreshTokenEntity(id, sessionId, userId, id, tokenHash, deviceIdHash,
                issuedAt, expiresAt);
    }

    /** A successor in an existing family, minted on rotation. */
    public static RefreshTokenEntity successor(UUID id, RefreshTokenEntity predecessor,
                                              byte[] tokenHash, Instant issuedAt, Instant expiresAt) {
        return new RefreshTokenEntity(id, predecessor.sessionId, predecessor.userId,
                predecessor.familyId, tokenHash, predecessor.deviceIdHash, issuedAt, expiresAt);
    }

    public boolean isUsable(Instant now) {
        return usedAt == null && revokedAt == null && expiresAt.isAfter(now);
    }

    /**
     * Whether a replay of this already-used token is within the benign-race window.
     *
     * <p>Inside the leeway a client that fired two refreshes gets the same treatment as a single one.
     * Outside it, the replay is treated as theft.
     */
    public boolean isWithinReuseLeeway(Instant now, java.time.Duration leeway) {
        return usedAt != null && !usedAt.plus(leeway).isBefore(now);
    }

    public void markUsed(UUID successorId, Instant now) {
        this.usedAt = now;
        this.replacedBy = successorId;
    }

    public void revoke(String reason, Instant now) {
        if (revokedAt == null) {
            this.revokedAt = now;
            this.revokeReason = reason;
        }
    }

    public UUID getId() {
        return id;
    }

    public UUID getSessionId() {
        return sessionId;
    }

    public UUID getUserId() {
        return userId;
    }

    public UUID getFamilyId() {
        return familyId;
    }

    public byte[] getDeviceIdHash() {
        return deviceIdHash == null ? null : deviceIdHash.clone();
    }

    public Instant getIssuedAt() {
        return issuedAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getUsedAt() {
        return usedAt;
    }

    public Instant getRevokedAt() {
        return revokedAt;
    }

    public String getRevokeReason() {
        return revokeReason;
    }

    public UUID getReplacedBy() {
        return replacedBy;
    }

    /** Never prints the token hash. */
    @Override
    public String toString() {
        return "RefreshTokenEntity[id=%s, family=%s, used=%s, revoked=%s]"
                .formatted(id, familyId, usedAt != null, revokedAt != null);
    }
}
