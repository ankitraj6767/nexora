package com.nexora.users.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * An export or deletion request, through its lifecycle.
 *
 * <h2>The grace period is the most important field here</h2>
 * A deletion request does not delete anything immediately. {@link #graceEndsAt} is when it becomes
 * irreversible, and until then the account is deactivated and the request cancellable. That is not caution
 * about our own correctness — it is that account deletion is the action people most often take in distress and
 * most often regret, and an irreversible button pressed at 2am is a product that loses people it did not need
 * to lose.
 *
 * <p>The grace period is also the window in which a <em>compromised</em> account's owner can undo what the
 * attacker did. Somebody who takes over an account and immediately deletes it destroys years of somebody's
 * life; with a grace period they merely inconvenience them.
 *
 * <h2>{@link #retentionExceptions} exists so the completion notice can be honest</h2>
 * Some things survive a deletion: an audit row naming the account as the subject of an enforcement, a
 * moderation case's evidence under legal hold, an aggregate that cannot be disaggregated. Telling somebody
 * "your data is deleted" when that is not exactly true is worse than telling them what survived and why —
 * because the first is a claim they may later discover is false.
 */
@Entity
@Table(name = "privacy_data_request")
public class DataRequestEntity {

    public enum RequestType {
        EXPORT, DELETION, CORRECTION, RESTRICTION, OBJECTION
    }

    /**
     * Where the request has got to.
     *
     * <p>{@code PARTIALLY_FULFILLED} is a real terminal state rather than a failure. A deletion that had to
     * retain something under legal hold is partially fulfilled, and recording it as {@code COMPLETED} would
     * make the record say we deleted everything when we did not.
     */
    public enum Status {
        RECEIVED, VERIFIED, IN_PROGRESS, COMPLETED, PARTIALLY_FULFILLED, REJECTED, CANCELLED;

        public boolean isTerminal() {
            return this == COMPLETED || this == PARTIALLY_FULFILLED
                    || this == REJECTED || this == CANCELLED;
        }

        /** Whether the request can still be called off by its owner. */
        public boolean isCancellable() {
            return this == RECEIVED || this == VERIFIED;
        }
    }

    /**
     * How long a deletion waits before it becomes irreversible.
     *
     * <p>Thirty days. Long enough that somebody who deleted an account in anger has had a weekend and a week to
     * reconsider, and long enough for the owner of a compromised account to notice and undo it. Short enough
     * that it is a grace period rather than a soft delete we never honour.
     */
    public static final Duration DELETION_GRACE = Duration.ofDays(30);

    /**
     * How long an export archive stays downloadable.
     *
     * <p>Seven days. An export is a complete copy of somebody's account sitting in object storage behind a
     * signed URL, so it is the single most valuable object we hold about them — the retention is short because
     * the risk of it existing outweighs the inconvenience of asking again.
     */
    public static final Duration EXPORT_AVAILABILITY = Duration.ofDays(7);

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "request_type", nullable = false, length = 24, updatable = false)
    private String requestType;

    @Column(name = "status", nullable = false, length = 32)
    private String status = Status.RECEIVED.name();

    @Column(name = "identity_verified_at")
    private Instant identityVerifiedAt;

    @Column(name = "verified_by")
    private UUID verifiedBy;

    @Column(name = "grace_ends_at")
    private Instant graceEndsAt;

    @Column(name = "started_at")
    private Instant startedAt;

    @Column(name = "completed_at")
    private Instant completedAt;

    /** SHA-256 of the export manifest, so somebody can verify the archive they downloaded is ours. */
    @Column(name = "manifest_hash")
    private byte[] manifestHash;

    @Column(name = "export_object_key", length = 500)
    private String exportObjectKey;

    @Column(name = "export_expires_at")
    private Instant exportExpiresAt;

    /*
     * retention_exceptions (jsonb) is deliberately UNMAPPED here and written through
     * DataRequestStore with an explicit ::jsonb cast. Hibernate sends a String to a jsonb column as varchar and
     * PostgreSQL refuses the insert — the same defect that took the moderation decision path down once.
     */

    @Column(name = "failure_reason", length = 500)
    private String failureReason;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    protected DataRequestEntity() {
        // JPA
    }

    private DataRequestEntity(UUID id, UUID userId, RequestType requestType, Instant now,
                              Instant graceEndsAt) {
        this.id = id;
        this.userId = userId;
        this.requestType = requestType.name();
        this.status = Status.RECEIVED.name();
        this.createdAt = now;
        this.graceEndsAt = graceEndsAt;
    }

    /**
     * A deletion request, already identity-verified.
     *
     * <p>Verified at creation because the endpoint confirms the caller's current password before reaching here —
     * they have just proved they hold the credential. Recording it rather than leaving it null means the
     * grace-period worker does not have to re-derive whether verification happened, and the saga can treat an
     * unverified deletion row as a bug rather than a case to handle.
     */
    public static DataRequestEntity deletion(UUID id, UUID userId, Instant now) {
        DataRequestEntity request =
                new DataRequestEntity(id, userId, RequestType.DELETION, now, now.plus(DELETION_GRACE));
        request.status = Status.VERIFIED.name();
        request.identityVerifiedAt = now;
        request.verifiedBy = userId;
        return request;
    }

    /** An export request. No grace period: producing a copy harms nothing and is reversible by deleting it. */
    public static DataRequestEntity export(UUID id, UUID userId, Instant now) {
        DataRequestEntity request =
                new DataRequestEntity(id, userId, RequestType.EXPORT, now, null);
        request.status = Status.VERIFIED.name();
        request.identityVerifiedAt = now;
        request.verifiedBy = userId;
        return request;
    }

    // ------------------------------------------------------------------ transitions

    public void markInProgress(Instant now) {
        this.status = Status.IN_PROGRESS.name();
        this.startedAt = now;
    }

    /**
     * Completes the request.
     *
     * @param partial true when something had to be retained. Recorded as {@code PARTIALLY_FULFILLED} rather than
     *                {@code COMPLETED}, so the record does not claim we deleted everything when we did not
     */
    public void markCompleted(Instant now, boolean partial) {
        this.status = partial ? Status.PARTIALLY_FULFILLED.name() : Status.COMPLETED.name();
        this.completedAt = now;
    }

    public void recordExport(String objectKey, byte[] hash, Instant expiresAt) {
        this.exportObjectKey = objectKey;
        this.manifestHash = hash;
        this.exportExpiresAt = expiresAt;
    }

    /**
     * Forgets where the archive was, once it has been deleted from storage.
     *
     * <p>{@code manifestHash} is deliberately <b>kept</b>. The archive is gone, but somebody who downloaded it
     * within the seven days still has it, and the whole point of storing the hash was so they could ask us what
     * it was and compare. Clearing it would destroy the only evidence that the copy in their possession is the
     * copy we produced — and would do so for no gain, since a 32-byte digest is not a copy of anything.
     *
     * <p>{@code exportExpiresAt} is cleared, because it is what {@code isExportDownloadable} reads and a stale
     * date on a row with no object is a row that advertises a download that 404s.
     */
    public void clearExport() {
        this.exportObjectKey = null;
        this.exportExpiresAt = null;
    }

    /**
     * Cancels the request at its owner's request.
     *
     * <p>The whole reason the grace period exists. Only valid while {@link #isCancellable()}; once the
     * saga has started, the data is already going.
     */
    public void cancel() {
        this.status = Status.CANCELLED.name();
    }

    public void markFailed(String reason) {
        this.status = Status.REJECTED.name();
        this.failureReason = truncateReason(reason);
    }

    /**
     * Ends the grace period now, so the deletion worker takes the request on its next pass. Staff use only, at the
     * account holder's request; the legal-hold checks in the saga still apply.
     */
    public void expedite(Instant now) {
        this.graceEndsAt = now;
    }

    /**
     * Puts a stalled or failed request back in the due queue: {@code VERIFIED}, with the failure cleared.
     * Keep a deletion's start time: an earlier attempt may already have erased data, so requeuing it must
     * never restore the owner's right to cancel and reactivate a partially erased account. An export has
     * no destructive participant and clears its start time normally.
     */
    public void resetForRerun() {
        this.status = Status.VERIFIED.name();
        if (getRequestType() != RequestType.DELETION) {
            this.startedAt = null;
        }
        this.failureReason = null;
    }

    /**
     * Records that an attempt failed, <b>without</b> moving the request to a terminal state.
     *
     * <p>Distinct from {@link #markFailed} and the distinction is the whole point. {@code markFailed} sets
     * {@link Status#REJECTED}, which is terminal and means "we are not doing this". A participant that could
     * not reach object storage has not caused a refusal — it has caused a retry. Using {@code markFailed}
     * here would abandon a deletion the person has asked for and is entitled to, and it would do so
     * silently, because a {@code REJECTED} row drops out of both the due queue and the stalled queue.
     *
     * <p>So the status is deliberately left at {@code IN_PROGRESS}: the request stays visible to
     * {@code findStalledDeletions}, the {@code nexora_deletion_stalled} gauge counts it, and the reason is
     * available to the person through {@code GET /api/v1/users/me/data-requests} and to support. The only
     * state this changes is the explanation.
     */
    public void recordAttemptFailure(String reason) {
        this.failureReason = truncateReason(reason);
    }

    /** Matches the column's 500-character bound, so a long stack-derived reason cannot fail the write. */
    private static String truncateReason(String reason) {
        if (reason == null) {
            return null;
        }
        return reason.length() > 500 ? reason.substring(0, 500) : reason;
    }

    // ------------------------------------------------------------------ queries

    public boolean isGraceElapsed(Instant now) {
        return graceEndsAt != null && !graceEndsAt.isAfter(now);
    }

    public boolean isCancellable() {
        return getStatus().isCancellable()
                && (getRequestType() != RequestType.DELETION || startedAt == null);
    }

    public boolean isExportDownloadable(Instant now) {
        return exportObjectKey != null && exportExpiresAt != null && exportExpiresAt.isAfter(now);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public RequestType getRequestType() {
        return RequestType.valueOf(requestType);
    }

    public Status getStatus() {
        return Status.valueOf(status);
    }

    public Instant getGraceEndsAt() {
        return graceEndsAt;
    }

    public Instant getStartedAt() {
        return startedAt;
    }

    public Instant getCompletedAt() {
        return completedAt;
    }

    public byte[] getManifestHash() {
        return manifestHash == null ? null : manifestHash.clone();
    }

    public String getExportObjectKey() {
        return exportObjectKey;
    }

    public Instant getExportExpiresAt() {
        return exportExpiresAt;
    }

    public String getFailureReason() {
        return failureReason;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    @Override
    public String toString() {
        return "DataRequestEntity[id=%s, user=%s, type=%s, status=%s, grace=%s]"
                .formatted(id, userId, requestType, status, graceEndsAt);
    }
}
