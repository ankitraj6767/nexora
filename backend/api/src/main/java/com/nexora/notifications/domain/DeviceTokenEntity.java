package com.nexora.notifications.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A push token for one app install.
 *
 * <p>A token identifies a physical device, which makes it personal data: it is deleted (not merely disabled) on
 * account erasure, and it moves to whichever account most recently registered it, so a shared phone never pushes
 * one person's notifications to the next person who signs in.
 */
@Entity
@Table(name = "notifications_device_token")
public class DeviceTokenEntity {

    /** A token that fails this many sends in a row, without one success, is disabled. */
    static final int FAILURE_CEILING = 5;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false)
    private UUID userId;

    @Column(name = "token", nullable = false, length = 500)
    private String token;

    @Column(name = "provider", nullable = false, length = 16)
    private String provider;

    @Column(name = "platform", nullable = false, length = 16)
    private String platform;

    @Column(name = "device_id_hash")
    private byte[] deviceIdHash;

    @Column(name = "app_version", length = 20)
    private String appVersion;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "last_success_at")
    private Instant lastSuccessAt;

    @Column(name = "failure_count", nullable = false)
    private short failureCount;

    @Column(name = "disabled_at")
    private Instant disabledAt;

    protected DeviceTokenEntity() {
    }

    public DeviceTokenEntity(UUID id, UUID userId, String token, String provider, String platform,
                             byte[] deviceIdHash, String appVersion, Instant now) {
        this.id = id;
        this.userId = userId;
        this.token = token;
        this.provider = provider;
        this.platform = platform;
        this.deviceIdHash = deviceIdHash;
        this.appVersion = appVersion;
        this.createdAt = now;
    }

    /** Re-registration: the same token, possibly for a different account. Revives a disabled token. */
    void reassign(UUID newUserId, String newPlatform, String newAppVersion, byte[] newDeviceIdHash) {
        if (!this.userId.equals(newUserId)) {
            this.lastSuccessAt = null; // delivery activity belongs to the previous account
        }
        this.userId = newUserId;
        this.platform = newPlatform;
        this.appVersion = newAppVersion;
        this.deviceIdHash = newDeviceIdHash;
        this.failureCount = 0;
        this.disabledAt = null;
    }

    void recordSuccess(Instant now) {
        this.lastSuccessAt = now;
        this.failureCount = 0;
    }

    void recordFailure(Instant now) {
        this.failureCount++;
        if (failureCount >= FAILURE_CEILING) {
            this.disabledAt = now;
        }
    }

    void disable(Instant now) {
        this.disabledAt = now;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getToken() {
        return token;
    }

    public String getProvider() {
        return provider;
    }

    public String getPlatform() {
        return platform;
    }

    public String getAppVersion() {
        return appVersion;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getLastSuccessAt() {
        return lastSuccessAt;
    }

    public boolean isDisabled() {
        return disabledAt != null;
    }
}
