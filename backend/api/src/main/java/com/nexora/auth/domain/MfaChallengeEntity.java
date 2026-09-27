package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A login that has passed the password step and is waiting on a second factor.
 *
 * <p>Lives in PostgreSQL rather than Redis. Redis is never authoritative in Nexora outside two
 * documented exceptions ({@code adr/0003}), and a half-completed login is a security decision: it must
 * not survive a rollback and must not vanish on a cache restart.
 *
 * <p>The client context captured at the password step is stored here and re-checked at the factor step,
 * so a ticket lifted off one device cannot be redeemed from another.
 */
@Entity
@Table(name = "auth_mfa_challenge")
public class MfaChallengeEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "ticket_hash", nullable = false, updatable = false)
    private byte[] ticketHash;

    @Column(name = "device_id_hash")
    private byte[] deviceIdHash;

    @Column(name = "platform", length = 16)
    private String platform;

    @Column(name = "app_version", length = 20)
    private String appVersion;

    @Column(name = "ip_address", length = 45)
    private String ipAddress;

    @Column(name = "user_agent", length = 500)
    private String userAgent;

    @Column(name = "approximate_city", length = 120)
    private String approximateCity;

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

    @Column(name = "first_factor", nullable = false, length = 16, updatable = false)
    private String firstFactor = "pwd";

    protected MfaChallengeEntity() {
        // JPA
    }

    public MfaChallengeEntity(UUID id, UUID userId, byte[] ticketHash,
                              ClientContext client, Instant createdAt, Instant expiresAt) {
        this(id, userId, ticketHash, "pwd", client, createdAt, expiresAt);
    }

    /** @param firstFactor the AMR of the factor already passed: {@code pwd} or {@code sms} (V1026) */
    public MfaChallengeEntity(UUID id, UUID userId, byte[] ticketHash, String firstFactor,
                              ClientContext client, Instant createdAt, Instant expiresAt) {
        this.firstFactor = firstFactor;
        this.id = id;
        this.userId = userId;
        this.ticketHash = ticketHash;
        this.deviceIdHash = client.deviceIdHash();
        this.platform = client.platform();
        this.appVersion = client.appVersion();
        this.ipAddress = client.ipAddress();
        this.userAgent = client.userAgent();
        this.approximateCity = client.approximateCity();
        this.createdAt = createdAt;
        this.expiresAt = expiresAt;
    }

    public boolean isOpen(Instant now) {
        return consumedAt == null && attempts < maxAttempts && expiresAt.isAfter(now);
    }

    // No recordFailedAttempt() or consume(): see the note in OtpChallengeEntity. Every mutation of this
    // row goes through AttemptLedger so it commits independently of the rejection it justifies.

    /** The context to open the session with, so the session reflects the real client. */
    public ClientContext capturedClient(String presentedDeviceId) {
        return new ClientContext(platform, appVersion, presentedDeviceId, ipAddress, userAgent,
                approximateCity);
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    /** {@code pwd} or {@code sms}; becomes the first AMR value of the session this ticket opens. */
    public String getFirstFactor() {
        return firstFactor == null ? "pwd" : firstFactor;
    }

    public byte[] getDeviceIdHash() {
        return deviceIdHash == null ? null : deviceIdHash.clone();
    }

    public int getAttempts() {
        return attempts;
    }

    public int getMaxAttempts() {
        return maxAttempts;
    }

    public short remainingAttempts() {
        return (short) Math.max(0, maxAttempts - attempts);
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getConsumedAt() {
        return consumedAt;
    }

    @Override
    public String toString() {
        return "MfaChallengeEntity[id=%s, userId=%s, attempts=%d/%d]"
                .formatted(id, userId, attempts, maxAttempts);
    }
}
