package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A one-time code sent to a contact point.
 *
 * <h2>The code length and the attempt cap are one control</h2>
 * A six-digit code is about 20 bits — trivially brute-forceable if you can guess a million times. It is
 * safe only because {@code maxAttempts} is 5 and {@code expiresAt} is 10 minutes away. Raising the cap or
 * extending the expiry without lengthening the code silently breaks the control, which is why both live
 * on the row rather than in a config value someone can nudge.
 *
 * <p>The attempt counter increments on the challenge row, not per request, so an attacker cannot reset
 * it by opening a new connection or rotating IPs. Exhausting it burns the challenge — the user must
 * request a new code, which costs them one tap and costs an attacker the whole guess budget.
 *
 * <h2>What is stored</h2>
 * {@code codeHash} is {@code sha256(code)} and {@code destinationHash} is
 * {@code hmac(pepper, normalisedDestination)}. Neither the code nor the address is stored in the clear,
 * so this table leaks neither a working credential nor an address book.
 */
@Entity
@Table(name = "auth_otp_challenge")
public class OtpChallengeEntity {

    /** Mirrors the {@code auth_otp_challenge_purpose_valid} check constraint. */
    public enum Purpose {
        /** Signing in with a code texted to a verified number (V1026). Independent of {@link #PHONE_VERIFICATION}. */
        PHONE_SIGN_IN,
        /**
         * Proving a number during phone-first registration (V1047). Its own purpose for the reason V1026 gave
         * {@link #PHONE_SIGN_IN} one: challenges are keyed on (destination, purpose), so a registration code can never
         * be redeemed as a sign-in or an add-this-number code, and requesting one never supersedes the others.
         */
        PHONE_REGISTRATION,
        EMAIL_VERIFICATION,
        PHONE_VERIFICATION,
        LOGIN_MFA,
        DEVICE_VERIFICATION,
        CONTACT_CHANGE,
        ACCOUNT_RECOVERY
    }

    public enum Channel {
        EMAIL, SMS, PUSH
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    /** Null for a challenge raised before an account is known (recovery by address). */
    @Column(name = "user_id", updatable = false)
    private UUID userId;

    @Column(name = "purpose", nullable = false, length = 32, updatable = false)
    private String purpose;

    @Column(name = "channel", nullable = false, length = 16, updatable = false)
    private String channel;

    @Column(name = "destination_hash", nullable = false, updatable = false)
    private byte[] destinationHash;

    @Column(name = "code_hash", nullable = false, updatable = false)
    private byte[] codeHash;

    @Column(name = "attempts", nullable = false)
    private short attempts;

    @Column(name = "max_attempts", nullable = false)
    private short maxAttempts = 5;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "expires_at", nullable = false)
    private Instant expiresAt;

    @Column(name = "consumed_at")
    private Instant consumedAt;

    protected OtpChallengeEntity() {
        // JPA
    }

    public OtpChallengeEntity(UUID id, UUID userId, Purpose purpose, Channel channel,
                              byte[] destinationHash, byte[] codeHash,
                              short maxAttempts, Instant createdAt, Instant expiresAt) {
        this.id = id;
        this.userId = userId;
        this.purpose = purpose.name();
        this.channel = channel.name();
        this.destinationHash = destinationHash;
        this.codeHash = codeHash;
        this.maxAttempts = maxAttempts;
        this.createdAt = createdAt;
        this.expiresAt = expiresAt;
    }

    public boolean isOpen(Instant now) {
        return consumedAt == null && attempts < maxAttempts && expiresAt.isAfter(now);
    }

    public boolean isExpired(Instant now) {
        return !expiresAt.isAfter(now);
    }

    public boolean attemptsExhausted() {
        return attempts >= maxAttempts;
    }

    // Deliberately no recordFailedAttempt() or consume() here.
    //
    // Mutating this row through the entity means the change belongs to the caller's transaction — and
    // the caller is usually about to throw, which rolls the change back and leaves the attempt counter
    // at zero forever. Every mutation of this row goes through AttemptLedger, which commits it
    // independently. Adding a setter here would quietly re-open that hole.

    public byte[] getCodeHash() {
        return codeHash.clone();
    }

    public byte[] getDestinationHash() {
        return destinationHash.clone();
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getPurpose() {
        return purpose;
    }

    public String getChannel() {
        return channel;
    }

    public short getAttempts() {
        return attempts;
    }

    public short getMaxAttempts() {
        return maxAttempts;
    }

    public short remainingAttempts() {
        return (short) Math.max(0, maxAttempts - attempts);
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getConsumedAt() {
        return consumedAt;
    }

    /** Never prints either hash. */
    @Override
    public String toString() {
        return "OtpChallengeEntity[id=%s, purpose=%s, channel=%s, attempts=%d/%d]"
                .formatted(id, purpose, channel, attempts, maxAttempts);
    }
}
