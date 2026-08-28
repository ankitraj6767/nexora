package com.nexora.media.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * The server's record of a presigned upload it authorised.
 *
 * <h2>Why this row exists at all</h2>
 * The presigned URL already encodes the key, type and length, and S3 enforces them. So the row is not what
 * makes the upload safe — it is what makes the upload <em>accountable</em>. Three things need it:
 *
 * <ul>
 *   <li><b>Completion.</b> The client tells us it finished; we compare what storage actually holds against
 *       what we authorised. Without the declared values recorded server-side we would have to trust the
 *       completion call's own numbers, which is the same as not checking.</li>
 *   <li><b>Single use.</b> {@code consumedAt} makes a completion idempotent and makes a second completion
 *       for the same ticket detectable.</li>
 *   <li><b>Expiry sweeping.</b> An unconsumed, expired ticket identifies an asset that will never arrive,
 *       so the {@code PENDING} row can be cleaned up rather than sitting in the table indefinitely.</li>
 * </ul>
 */
@Entity
@Table(name = "media_upload_ticket")
public class UploadTicketEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "asset_id", nullable = false, updatable = false)
    private UUID assetId;

    @Column(name = "owner_id", nullable = false, updatable = false)
    private UUID ownerId;

    @Column(name = "declared_content_type", nullable = false, length = 100, updatable = false)
    private String declaredContentType;

    /** Pinned into the presigned PUT as an exact {@code Content-Length} condition. */
    @Column(name = "declared_byte_size", nullable = false, updatable = false)
    private long declaredByteSize;

    @Column(name = "storage_key", nullable = false, length = 500, updatable = false)
    private String storageKey;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "expires_at", nullable = false, updatable = false)
    private Instant expiresAt;

    @Column(name = "consumed_at")
    private Instant consumedAt;

    protected UploadTicketEntity() {
        // JPA
    }

    public UploadTicketEntity(UUID id, UUID assetId, UUID ownerId, String declaredContentType,
                             long declaredByteSize, String storageKey, Instant now, Instant expiresAt) {
        this.id = id;
        this.assetId = assetId;
        this.ownerId = ownerId;
        this.declaredContentType = declaredContentType;
        this.declaredByteSize = declaredByteSize;
        this.storageKey = storageKey;
        this.createdAt = now;
        this.expiresAt = expiresAt;
    }

    public void consume(Instant now) {
        if (this.consumedAt == null) {
            this.consumedAt = now;
        }
    }

    public boolean isConsumed() {
        return consumedAt != null;
    }

    public boolean isExpired(Instant now) {
        return expiresAt.isBefore(now);
    }

    public UUID getId() {
        return id;
    }

    public UUID getAssetId() {
        return assetId;
    }

    public UUID getOwnerId() {
        return ownerId;
    }

    public String getDeclaredContentType() {
        return declaredContentType;
    }

    public long getDeclaredByteSize() {
        return declaredByteSize;
    }

    public String getStorageKey() {
        return storageKey;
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

    @Override
    public String toString() {
        return "UploadTicketEntity[id=%s, asset=%s, owner=%s, consumed=%s]"
                .formatted(id, assetId, ownerId, isConsumed());
    }
}
