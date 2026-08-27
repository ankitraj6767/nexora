package com.nexora.security.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One authentication attempt.
 *
 * <p>Three jobs, and all three need the failures as well as the successes:
 * <ol>
 *   <li>The user-facing "recent sign-ins" screen, which is only useful if it shows the attempt
 *       somebody did not recognise.</li>
 *   <li>New-device alerting.</li>
 *   <li>Credential-stuffing detection, where the signal <em>is</em> the miss pattern — a spray across
 *       many accounts from one ASN looks like nothing at all if only successes are stored.</li>
 * </ol>
 *
 * <p>{@code userId} is null for an attempt against an address that does not exist. The row is still
 * written, deliberately: those attempts are the clearest stuffing evidence there is.
 *
 * <p>IP addresses are truncated to /24 or /48 after 90 days by {@code IpTruncationWorker}
 * ({@code PRIVACY_MODEL.md} §7).
 */
@Entity
@Table(name = "security_login_event")
public class LoginEventEntity {

    /** Mirrors the {@code security_login_event_outcome_valid} check constraint. */
    public enum Outcome {
        SUCCESS,
        FAILED_CREDENTIALS,
        FAILED_MFA,
        FAILED_LOCKED,
        FAILED_UNKNOWN_ACCOUNT,
        FAILED_STATE,
        THROTTLED
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id")
    private UUID userId;

    @Column(name = "outcome", nullable = false, length = 32)
    private String outcome;

    @Column(name = "failure_reason", length = 64)
    private String failureReason;

    @Column(name = "method", length = 16)
    private String method;

    @Column(name = "ip_address", length = 45)
    private String ipAddress;

    @Column(name = "asn")
    private Integer asn;

    @Column(name = "approximate_city", length = 120)
    private String approximateCity;

    @Column(name = "device_id_hash")
    private byte[] deviceIdHash;

    @Column(name = "platform", length = 16)
    private String platform;

    @Column(name = "app_version", length = 20)
    private String appVersion;

    @Column(name = "is_new_device", nullable = false)
    private boolean newDevice;

    @Column(name = "session_id")
    private UUID sessionId;

    @Column(name = "request_id", length = 64)
    private String requestId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected LoginEventEntity() {
        // JPA
    }

    public LoginEventEntity(UUID id,
                            UUID userId,
                            Outcome outcome,
                            String failureReason,
                            String method,
                            String ipAddress,
                            String approximateCity,
                            byte[] deviceIdHash,
                            String platform,
                            String appVersion,
                            boolean newDevice,
                            UUID sessionId,
                            String requestId,
                            Instant createdAt) {
        this.id = id;
        this.userId = userId;
        this.outcome = outcome.name();
        this.failureReason = failureReason;
        this.method = method;
        this.ipAddress = ipAddress;
        this.approximateCity = approximateCity;
        this.deviceIdHash = deviceIdHash;
        this.platform = platform;
        this.appVersion = appVersion;
        this.newDevice = newDevice;
        this.sessionId = sessionId;
        this.requestId = requestId;
        this.createdAt = createdAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getOutcome() {
        return outcome;
    }

    public String getFailureReason() {
        return failureReason;
    }

    public String getMethod() {
        return method;
    }

    public String getIpAddress() {
        return ipAddress;
    }

    public Integer getAsn() {
        return asn;
    }

    public String getApproximateCity() {
        return approximateCity;
    }

    public String getPlatform() {
        return platform;
    }

    public String getAppVersion() {
        return appVersion;
    }

    public boolean isNewDevice() {
        return newDevice;
    }

    public UUID getSessionId() {
        return sessionId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the IP or the device hash. */
    @Override
    public String toString() {
        return "LoginEventEntity[id=%s, userId=%s, outcome=%s]".formatted(id, userId, outcome);
    }
}
