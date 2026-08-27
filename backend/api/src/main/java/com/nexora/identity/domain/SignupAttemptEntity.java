package com.nexora.identity.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One registration attempt, successful or not.
 *
 * <p>Recorded for every attempt including refusals, because the <em>pattern</em> of refusals is the
 * signal. A single throttled signup is noise; forty from one /24 inside a minute is a farm
 * ({@code THREAT_MODEL.md} T-14), and that shape only exists if the misses are stored.
 *
 * <p>{@code userId} is null when the attempt never produced an account. {@code ipAddress} is truncated
 * to /24 or /48 after 90 days by {@code IpTruncationWorker}.
 */
@Entity
@Table(name = "identity_signup_attempt")
public class SignupAttemptEntity {

    public enum Method {
        EMAIL, PHONE, GOOGLE, APPLE
    }

    public enum Outcome {
        CREATED, REFUSED, THROTTLED, DUPLICATE
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id")
    private UUID userId;

    @Column(name = "method", nullable = false, length = 16, updatable = false)
    private String method;

    @Column(name = "ip_address", length = 45)
    private String ipAddress;

    @Column(name = "device_id_hash")
    private byte[] deviceIdHash;

    @Column(name = "email_domain", length = 255)
    private String emailDomain;

    @Column(name = "client_fingerprint", length = 128)
    private String clientFingerprint;

    @Column(name = "outcome", nullable = false, length = 24)
    private String outcome;

    @Column(name = "refusal_reason", length = 64)
    private String refusalReason;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected SignupAttemptEntity() {
        // JPA
    }

    private SignupAttemptEntity(UUID id, UUID userId, Method method, String ipAddress,
                                byte[] deviceIdHash, String emailDomain, String clientFingerprint,
                                Outcome outcome, String refusalReason, Instant createdAt) {
        this.id = id;
        this.userId = userId;
        this.method = method.name();
        this.ipAddress = ipAddress;
        this.deviceIdHash = deviceIdHash;
        this.emailDomain = emailDomain;
        this.clientFingerprint = clientFingerprint;
        this.outcome = outcome.name();
        this.refusalReason = refusalReason;
        this.createdAt = createdAt;
    }

    public static SignupAttemptEntity created(UUID id, UUID userId, Method method, String ipAddress,
                                             byte[] deviceIdHash, String emailDomain,
                                             String clientFingerprint, Instant now) {
        return new SignupAttemptEntity(id, userId, method, ipAddress, deviceIdHash, emailDomain,
                clientFingerprint, Outcome.CREATED, null, now);
    }

    public static SignupAttemptEntity refused(UUID id, Method method, String ipAddress,
                                             byte[] deviceIdHash, String emailDomain,
                                             String clientFingerprint, Outcome outcome,
                                             String refusalReason, Instant now) {
        return new SignupAttemptEntity(id, null, method, ipAddress, deviceIdHash, emailDomain,
                clientFingerprint, outcome, refusalReason, now);
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getMethod() {
        return method;
    }

    public String getOutcome() {
        return outcome;
    }

    public String getRefusalReason() {
        return refusalReason;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the IP, the email domain or the fingerprint. */
    @Override
    public String toString() {
        return "SignupAttemptEntity[id=%s, method=%s, outcome=%s]".formatted(id, method, outcome);
    }
}
