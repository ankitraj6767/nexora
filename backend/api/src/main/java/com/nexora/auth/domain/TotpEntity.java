package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A TOTP enrolment.
 *
 * <h2>Unconfirmed rows do not satisfy MFA</h2>
 * Enrolment is two steps: the server generates a seed and shows the QR code, then the user proves they
 * scanned it by entering a code. Only the second step sets {@code confirmedAt}. Treating step one as
 * enrolment would let a user lock themselves out by scanning nothing — and would let an attacker who
 * briefly holds a session add a factor the owner cannot produce.
 *
 * <h2>The seed is encrypted, not hashed</h2>
 * Verifying a TOTP code requires recomputing it from the original seed, so hashing is not an option. The
 * seed is sealed with AES-256-GCM by {@code SecretBox}, which means a database read alone does not yield
 * a working second factor — the attacker also needs the data-encryption key.
 *
 * <p>{@code lastUsedAt} is stored so a replay of the same 30-second window can be refused. Without it,
 * a code observed over someone's shoulder stays valid for the rest of its window.
 */
@Entity
@Table(name = "auth_mfa_totp")
public class TotpEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "secret_encrypted", nullable = false)
    private byte[] secretEncrypted;

    @Column(name = "digits", nullable = false)
    private short digits = 6;

    @Column(name = "period_seconds", nullable = false)
    private short periodSeconds = 30;

    @Column(name = "confirmed_at")
    private Instant confirmedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "last_used_at")
    private Instant lastUsedAt;

    protected TotpEntity() {
        // JPA
    }

    public TotpEntity(UUID userId, byte[] secretEncrypted, Instant createdAt) {
        this.userId = userId;
        this.secretEncrypted = secretEncrypted;
        this.createdAt = createdAt;
    }

    public boolean isConfirmed() {
        return confirmedAt != null;
    }

    public void confirm(Instant now) {
        this.confirmedAt = now;
        this.lastUsedAt = now;
    }

    /** Replaces the seed. Used when a user re-enrols after losing their authenticator. */
    public void replaceSecret(byte[] newSecretEncrypted, Instant now) {
        this.secretEncrypted = newSecretEncrypted;
        this.confirmedAt = null;
        this.lastUsedAt = null;
        this.createdAt = now;
    }

    public void recordUse(Instant now) {
        this.lastUsedAt = now;
    }

    /**
     * Whether a code from the given time-step has already been accepted.
     *
     * <p>Compares at time-step granularity rather than by exact instant, because the same code is valid
     * for the whole step and the replay we are refusing is "the same code again", not "the same
     * millisecond again".
     */
    public boolean isReplayOfCurrentStep(Instant now) {
        if (lastUsedAt == null) {
            return false;
        }
        long previousStep = lastUsedAt.getEpochSecond() / periodSeconds;
        long currentStep = now.getEpochSecond() / periodSeconds;
        return previousStep == currentStep;
    }

    public UUID getUserId() {
        return userId;
    }

    public byte[] getSecretEncrypted() {
        return secretEncrypted.clone();
    }

    public short getDigits() {
        return digits;
    }

    public short getPeriodSeconds() {
        return periodSeconds;
    }

    public Instant getConfirmedAt() {
        return confirmedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getLastUsedAt() {
        return lastUsedAt;
    }

    /** Never prints the sealed secret. */
    @Override
    public String toString() {
        return "TotpEntity[userId=%s, confirmed=%s]".formatted(userId, isConfirmed());
    }
}
