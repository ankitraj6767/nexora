package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One in-flight WebAuthn ceremony.
 *
 * <p>Lives in PostgreSQL for the same reason {@link MfaChallengeEntity} does: a half-completed
 * authentication is a security decision, so it must not survive a rollback and must not vanish when a
 * cache node restarts mid-sign-in ({@code adr/0003}).
 *
 * <h2>The challenge is stored whole, not hashed</h2>
 * Every other one-time value in this module is stored as a digest, because it is a bearer credential and
 * the server only ever needs to recognise it. A WebAuthn challenge is not a credential: it is a nonce
 * the authenticator signs <em>over</em>. Verification compares the bytes the client echoed back inside
 * signed {@code clientDataJSON} against the bytes we issued, so the server needs the original. Knowing a
 * challenge grants nothing without a private key that will sign it, which is exactly why it can be
 * stored in the clear when a reset token cannot.
 */
@Entity
@Table(name = "auth_webauthn_challenge")
public class WebauthnChallengeEntity {

    public enum Ceremony {
        /** Enrolling a new key for a known account. */
        REGISTRATION,
        /** Proving possession of a registered key: login second factor, or step-up. */
        ASSERTION
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    /**
     * Null only for a discoverable-credential assertion, where the account is not known until the
     * authenticator answers. A registration always knows, and the database refuses the other case.
     */
    @Column(name = "user_id", updatable = false)
    private UUID userId;

    @Column(name = "challenge", nullable = false, updatable = false)
    private byte[] challenge;

    @Column(name = "ceremony", nullable = false, updatable = false, length = 16)
    @jakarta.persistence.Enumerated(jakarta.persistence.EnumType.STRING)
    private Ceremony ceremony;

    @Column(name = "mfa_challenge_id", updatable = false)
    private UUID mfaChallengeId;

    @Column(name = "device_id_hash", updatable = false)
    private byte[] deviceIdHash;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "expires_at", nullable = false, updatable = false)
    private Instant expiresAt;

    @Column(name = "consumed_at")
    private Instant consumedAt;

    protected WebauthnChallengeEntity() {
        // JPA
    }

    public WebauthnChallengeEntity(UUID id, UUID userId, byte[] challenge, Ceremony ceremony,
                                   UUID mfaChallengeId, byte[] deviceIdHash,
                                   Instant createdAt, Instant expiresAt) {
        this.id = id;
        this.userId = userId;
        this.challenge = challenge.clone();
        this.ceremony = ceremony;
        this.mfaChallengeId = mfaChallengeId;
        this.deviceIdHash = deviceIdHash == null ? null : deviceIdHash.clone();
        this.createdAt = createdAt;
        this.expiresAt = expiresAt;
    }

    public boolean isOpen(Instant now) {
        return consumedAt == null && expiresAt.isAfter(now);
    }

    /**
     * Marks the ceremony spent.
     *
     * <p>Called before the signature is verified, not after. A challenge that has been presented is
     * spent whatever the outcome — otherwise a failed attempt leaves it live and an attacker gets
     * unlimited tries against one nonce, which is the whole thing a nonce is for. The caller commits
     * this independently of the verification result for the same reason {@link AttemptLedger} exists.
     */
    public void consume(Instant now) {
        if (consumedAt == null) {
            this.consumedAt = now;
        }
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public byte[] getChallenge() {
        return challenge.clone();
    }

    public Ceremony getCeremony() {
        return ceremony;
    }

    public UUID getMfaChallengeId() {
        return mfaChallengeId;
    }

    public byte[] getDeviceIdHash() {
        return deviceIdHash == null ? null : deviceIdHash.clone();
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getConsumedAt() {
        return consumedAt;
    }

    @Override
    public String toString() {
        return "WebauthnChallengeEntity[id=%s, ceremony=%s, userId=%s, consumed=%s]"
                .formatted(id, ceremony, userId, consumedAt != null);
    }
}
