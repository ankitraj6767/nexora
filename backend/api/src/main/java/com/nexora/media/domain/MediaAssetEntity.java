package com.nexora.media.domain;

import com.nexora.platform.outbound.MalwareScanner;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.DynamicUpdate;

import java.time.Instant;
import java.util.UUID;

/**
 * One piece of media, through its whole lifecycle.
 *
 * <h2>The states are real and are shown to the user</h2>
 * {@code PENDING → UPLOADED → PROCESSING → READY}, with {@code FAILED} and {@code REJECTED} as terminal
 * alternatives. Every one of them is surfaced, because "your video is still processing" is honest and a
 * spinner that never resolves is not. The distinction that matters most is {@code FAILED} versus
 * {@code REJECTED}: the first is our problem and is retryable, the second is a policy decision and is not.
 * Merging them would tell a user their photo was corrupt when it was actually refused.
 *
 * <h2>Why the row exists before the bytes do</h2>
 * The asset is created in {@code PENDING} when the upload ticket is issued, so the server has already
 * chosen the storage key and recorded who owns it. A client that could present bytes without a prior row
 * would be choosing its own key, and the whole authorization model for uploads rests on it not being able
 * to ({@code THREAT_MODEL.md} T-10).
 */
@Entity
@Table(name = "media_asset")
// Only changed columns are written. Without this, the processing worker — which holds the row across a
// multi-second decode and then saves the whole entity — overwrote whatever the API had written meanwhile:
// alt text set, and the post attachment made, while the photo was processing were silently reverted. The
// composer posts the moment an upload completes, so that race was the common case rather than a corner.
// The two writers touch disjoint columns, so column-level updates are sufficient and no retry is needed.
@DynamicUpdate
public class MediaAssetEntity {

    public enum Kind {
        IMAGE, VIDEO, GIF, AUDIO, DOCUMENT,
        /** A WebVTT caption track (V1045). Attachable only to a video, through {@code media_caption}. */
        CAPTION
    }

    public enum Status {
        /** Ticket issued, bytes not yet observed. */
        PENDING,
        /** Bytes present in the uploads bucket and confirmed against the ticket. */
        UPLOADED,
        /** Being validated, scanned and transcoded. */
        PROCESSING,
        /** Promoted to the media bucket, variants exist, safe to serve. */
        READY,
        /** Something went wrong on our side. Retryable. */
        FAILED,
        /** Refused by policy — malware, disallowed type, a known-bad hash. Terminal. */
        REJECTED;

        public boolean isTerminal() {
            return this == READY || this == REJECTED;
        }
    }

    /** What the asset is attached to. An asset with no attachment after 24 hours is an orphan. */
    public enum AttachmentType {
        POST, COMMENT, MESSAGE, STORY, PROFILE_AVATAR, PROFILE_COVER, PAGE_AVATAR, COMMUNITY_BANNER,
        /** A caption asset attached to a video asset; {@code attached_to_id} is the video's asset id. */
        VIDEO_CAPTION
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "owner_id", nullable = false, updatable = false)
    private UUID ownerId;

    @Column(name = "kind", nullable = false, length = 16)
    private String kind;

    @Column(name = "status", nullable = false, length = 16)
    private String status = Status.PENDING.name();

    /** {@code {ownerId}/{mediaId}/original.{ext}}. Server-generated; the client never chooses it. */
    @Column(name = "storage_key", nullable = false, length = 500, updatable = false)
    private String storageKey;

    @Column(name = "content_type", nullable = false, length = 100)
    private String contentType;

    @Column(name = "byte_size")
    private Long byteSize;

    @Column(name = "width")
    private Integer width;

    @Column(name = "height")
    private Integer height;

    @Column(name = "duration_ms")
    private Integer durationMs;

    @Column(name = "sha256")
    private byte[] sha256;

    /**
     * Computed and stored; <b>matched against nothing</b>.
     *
     * <p>Stored now so the capability exists when perceptual matching is built, and named honestly so
     * nobody reads its presence as evidence that duplicate-image detection is running
     * ({@code MODERATION_SYSTEM.md} §1.3).
     */
    @Column(name = "perceptual_hash")
    private byte[] perceptualHash;

    /** Gradient placeholder, so a feed on a slow connection shows shapes rather than grey rectangles. */
    @Column(name = "blurhash", length = 64)
    private String blurhash;

    @Column(name = "alt_text", length = 1000)
    private String altText;

    @Column(name = "rejection_reason", length = 64)
    private String rejectionReason;

    @Column(name = "processing_error", length = 500)
    private String processingError;

    /**
     * The malware verdict, recorded rather than inferred.
     *
     * <p>{@code UNSCANNED} is stored distinctly from {@code CLEAN} so that a pipeline run with no scanner
     * configured never masquerades as a scanned one.
     */
    @Column(name = "scan_verdict", length = 16)
    private String scanVerdict;

    @Column(name = "scanned_at")
    private Instant scannedAt;

    /**
     * Bounds retries.
     *
     * <p>Without it, {@code FAILED} is reclaimed by the worker on every pass forever. An asset that cannot be
     * processed would become a permanent CPU cost that presents as a healthy worker with high utilisation —
     * the same failure the outbox worker's attempt cap exists to prevent.
     */
    @Column(name = "processing_attempts", nullable = false)
    private int processingAttempts;

    /** When the current attempt was claimed (V1028); the video worker's lease. */
    @Column(name = "processing_started_at")
    private Instant processingStartedAt;

    @Column(name = "attached_to_type", length = 24)
    private String attachedToType;

    @Column(name = "attached_to_id")
    private UUID attachedToId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "uploaded_at")
    private Instant uploadedAt;

    @Column(name = "ready_at")
    private Instant readyAt;

    @Column(name = "deleted_at")
    private Instant deletedAt;

    protected MediaAssetEntity() {
        // JPA
    }

    private MediaAssetEntity(UUID id, UUID ownerId, Kind kind, String storageKey, String contentType,
                             long declaredBytes, Instant now) {
        this.id = id;
        this.ownerId = ownerId;
        this.kind = kind.name();
        this.storageKey = storageKey;
        this.contentType = contentType;
        this.byteSize = declaredBytes;
        this.status = Status.PENDING.name();
        this.createdAt = now;
    }

    /**
     * Creates the {@code PENDING} row that an upload ticket refers to.
     *
     * @param declaredBytes the client's declared length. Recorded so the worker can compare it against the
     *                      length storage actually observed — a mismatch means the ticket was reused or the
     *                      pin failed, and either is a reason to refuse rather than to trust the new value
     */
    public static MediaAssetEntity pending(UUID id, UUID ownerId, Kind kind, String storageKey,
                                           String contentType, long declaredBytes, Instant now) {
        return new MediaAssetEntity(id, ownerId, kind, storageKey, contentType, declaredBytes, now);
    }

    // ------------------------------------------------------------------ transitions

    /** Bytes observed in storage and consistent with the ticket. */
    public void markUploaded(long observedBytes, Instant now) {
        this.status = Status.UPLOADED.name();
        this.byteSize = observedBytes;
        this.uploadedAt = now;
    }

    /**
     * Claims the asset for a processing attempt.
     *
     * <p>Increments the attempt counter <em>here</em>, at claim time, rather than in {@link #markFailed}. The
     * difference matters: a worker killed mid-decode never reaches {@code markFailed}, so counting on failure
     * would let a payload that reliably crashes the process be retried without limit — the attempts would only
     * ever be recorded for failures that were orderly enough to record themselves.
     */
    public void markProcessing() {
        this.status = Status.PROCESSING.name();
        this.processingError = null;
        this.processingAttempts++;
    }

    /** {@link #markProcessing()} plus the lease start, for work that outlives one scheduler pass. */
    public void markProcessing(Instant now) {
        markProcessing();
        this.processingStartedAt = now;
    }

    public void recordScan(MalwareScanner.Verdict verdict, Instant now) {
        this.scanVerdict = verdict.name();
        this.scannedAt = now;
    }

    public void recordProbe(Integer width, Integer height, Integer durationMs,
                            byte[] sha256, String blurhash) {
        this.width = width;
        this.height = height;
        this.durationMs = durationMs;
        this.sha256 = sha256;
        this.blurhash = blurhash;
    }

    public void markReady(Instant now) {
        this.status = Status.READY.name();
        this.readyAt = now;
        this.processingError = null;
    }

    /**
     * Our fault, and retryable.
     *
     * <p>The message is truncated to the column width rather than allowed to throw on insert: a processing
     * failure that then fails to record itself leaves the asset stuck in {@code PROCESSING} forever, which
     * is a worse outcome than a clipped message.
     */
    public void markFailed(String error) {
        this.status = Status.FAILED.name();
        this.processingError = error == null ? null
                : error.length() > 500 ? error.substring(0, 500) : error;
    }

    /** A policy decision. Terminal, and the reason is a stable code rather than prose. */
    public void markRejected(String reason) {
        this.status = Status.REJECTED.name();
        this.rejectionReason = reason == null ? "REJECTED"
                : reason.length() > 64 ? reason.substring(0, 64) : reason;
    }

    /**
     * Records what this asset now belongs to.
     *
     * <p>Attachment is what takes the asset off the orphan reaper's list, so it must happen in the same
     * transaction as the content it is attached to. An asset attached to a post that failed to save would
     * be retained forever with nothing pointing at it.
     */
    public void attachTo(AttachmentType type, UUID targetId) {
        this.attachedToType = type.name();
        this.attachedToId = targetId;
    }

    public void detach() {
        this.attachedToType = null;
        this.attachedToId = null;
    }

    public void setAltText(String value) {
        this.altText = value;
    }

    public void softDelete(Instant now) {
        if (this.deletedAt == null) {
            this.deletedAt = now;
        }
    }

    // ------------------------------------------------------------------ queries

    public boolean isDeleted() {
        return deletedAt != null;
    }

    public boolean isReady() {
        return Status.READY.name().equals(status);
    }

    public boolean isAttached() {
        return attachedToId != null;
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getOwnerId() {
        return ownerId;
    }

    public Kind getKind() {
        return Kind.valueOf(kind);
    }

    public Status getStatus() {
        return Status.valueOf(status);
    }

    public String getStorageKey() {
        return storageKey;
    }

    public String getContentType() {
        return contentType;
    }

    public Long getByteSize() {
        return byteSize;
    }

    public Integer getWidth() {
        return width;
    }

    public Integer getHeight() {
        return height;
    }

    public Integer getDurationMs() {
        return durationMs;
    }

    public byte[] getSha256() {
        return sha256 == null ? null : sha256.clone();
    }

    public byte[] getPerceptualHash() {
        return perceptualHash == null ? null : perceptualHash.clone();
    }

    public String getBlurhash() {
        return blurhash;
    }

    public String getAltText() {
        return altText;
    }

    public String getRejectionReason() {
        return rejectionReason;
    }

    public String getProcessingError() {
        return processingError;
    }

    public String getScanVerdict() {
        return scanVerdict;
    }

    public Instant getScannedAt() {
        return scannedAt;
    }

    public int getProcessingAttempts() {
        return processingAttempts;
    }

    public AttachmentType getAttachedToType() {
        return attachedToType == null ? null : AttachmentType.valueOf(attachedToType);
    }

    public UUID getAttachedToId() {
        return attachedToId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getReadyAt() {
        return readyAt;
    }

    @Override
    public String toString() {
        return "MediaAssetEntity[id=%s, owner=%s, kind=%s, status=%s]"
                .formatted(id, ownerId, kind, status);
    }
}
