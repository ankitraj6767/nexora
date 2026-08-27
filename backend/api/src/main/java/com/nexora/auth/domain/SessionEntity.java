package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One sign-in on one device.
 *
 * <p>Surfaced to the user as "your devices", which is the point: a session list with a working remote
 * revoke is the single most useful account-security control a person actually operates themselves.
 *
 * <p>Revoked rows are retained (not deleted) for 90 days, because an account-takeover investigation
 * needs to see the session that was used, not the absence of one.
 */
@Entity
@Table(name = "auth_session")
public class SessionEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    /** Hashed, never the raw client-supplied device id. Binds refresh tokens to a device. */
    @Column(name = "device_id_hash")
    private byte[] deviceIdHash;

    @Column(name = "platform", length = 16)
    private String platform;

    @Column(name = "app_version", length = 20)
    private String appVersion;

    /** Truncated to /24 or /48 after 90 days by {@code IpTruncationWorker}. */
    @Column(name = "ip_address", length = 45)
    private String ipAddress;

    @Column(name = "user_agent", length = 500)
    private String userAgent;

    /** City-level only. Nexora collects no precise geolocation anywhere. */
    @Column(name = "approximate_city", length = 120)
    private String approximateCity;

    /**
     * How this session authenticated: {@code pwd}, {@code otp}, {@code webauthn}, {@code oauth}.
     *
     * <p>What actually happened, not what the account is capable of — which is why MFA and step-up
     * checks read this rather than the account's enrolled factors.
     */
    @Column(name = "auth_methods", columnDefinition = "varchar(24)[]")
    private String[] authMethods = new String[0];

    @Column(name = "last_step_up_at")
    private Instant lastStepUpAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "last_seen_at", nullable = false)
    private Instant lastSeenAt;

    @Column(name = "revoked_at")
    private Instant revokedAt;

    @Column(name = "revoke_reason", length = 64)
    private String revokeReason;

    protected SessionEntity() {
        // JPA
    }

    private SessionEntity(UUID id, UUID userId, byte[] deviceIdHash, String platform,
                          String appVersion, String ipAddress, String userAgent,
                          String approximateCity, String[] authMethods, Instant now) {
        this.id = id;
        this.userId = userId;
        this.deviceIdHash = deviceIdHash;
        this.platform = platform;
        this.appVersion = appVersion;
        this.ipAddress = ipAddress;
        this.userAgent = userAgent;
        this.approximateCity = approximateCity;
        this.authMethods = authMethods == null ? new String[0] : authMethods.clone();
        this.createdAt = now;
        this.lastSeenAt = now;
        // A password-only login has not stepped up. Setting this at creation would let a
        // freshly-logged-in session change a password without re-confirming, which is the
        // exact scenario step-up exists to cover.
        this.lastStepUpAt = containsStrongFactor(this.authMethods) ? now : null;
    }

    public static SessionEntity open(UUID id,
                                     UUID userId,
                                     byte[] deviceIdHash,
                                     String platform,
                                     String appVersion,
                                     String ipAddress,
                                     String userAgent,
                                     String approximateCity,
                                     String[] authMethods,
                                     Instant now) {
        return new SessionEntity(id, userId, deviceIdHash, platform, appVersion,
                ipAddress, userAgent, approximateCity, authMethods, now);
    }

    private static boolean containsStrongFactor(String[] methods) {
        for (String method : methods) {
            if ("otp".equals(method) || "webauthn".equals(method)) {
                return true;
            }
        }
        return false;
    }

    public boolean isLive(Instant now) {
        return revokedAt == null;
    }

    public void revoke(String reason, Instant now) {
        if (revokedAt == null) {
            this.revokedAt = now;
            this.revokeReason = reason;
        }
    }

    /** Records a step-up. Extends the window in which sensitive actions are permitted. */
    public void recordStepUp(Instant now) {
        this.lastStepUpAt = now;
    }

    /**
     * Bucketed to five minutes.
     *
     * @return true when the row needs saving
     */
    public boolean touch(Instant now) {
        if (lastSeenAt != null && lastSeenAt.plusSeconds(300).isAfter(now)) {
            return false;
        }
        this.lastSeenAt = now;
        return true;
    }

    public void addAuthMethod(String method, Instant now) {
        for (String existing : authMethods) {
            if (existing.equals(method)) {
                return;
            }
        }
        String[] extended = java.util.Arrays.copyOf(authMethods, authMethods.length + 1);
        extended[authMethods.length] = method;
        this.authMethods = extended;
        if ("otp".equals(method) || "webauthn".equals(method)) {
            this.lastStepUpAt = now;
        }
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public byte[] getDeviceIdHash() {
        return deviceIdHash == null ? null : deviceIdHash.clone();
    }

    public String getPlatform() {
        return platform;
    }

    public String getAppVersion() {
        return appVersion;
    }

    public String getIpAddress() {
        return ipAddress;
    }

    public String getUserAgent() {
        return userAgent;
    }

    public String getApproximateCity() {
        return approximateCity;
    }

    public String[] getAuthMethods() {
        return authMethods.clone();
    }

    public Instant getLastStepUpAt() {
        return lastStepUpAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getLastSeenAt() {
        return lastSeenAt;
    }

    public Instant getRevokedAt() {
        return revokedAt;
    }

    public String getRevokeReason() {
        return revokeReason;
    }

    /** Never prints the IP or user agent. */
    @Override
    public String toString() {
        return "SessionEntity[id=%s, userId=%s, platform=%s, live=%s]"
                .formatted(id, userId, platform, revokedAt == null);
    }
}
