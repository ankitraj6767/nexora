package com.nexora.communities.infrastructure;

import com.nexora.communities.api.CommunityQuarantine;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.UUID;

/**
 * Quarantine-only writes under the current community row lock. No ordinary community ORM update may write
 * these fields, and this adapter never reads or modifies membership, identity or moderation tables.
 */
@Repository
public class CommunityQuarantineStore implements CommunityQuarantine {
    private static final int EXPIRY_BATCH_MAX = 500;
    private final JdbcTemplate jdbc;

    public CommunityQuarantineStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean apply(UUID communityId, UUID expectedOwnerId, UUID caseId, UUID decisionId,
                         Instant appliedAt, Instant expiresAt, PublicReasonCode publicReasonCode) {
        Objects.requireNonNull(communityId);
        Objects.requireNonNull(expectedOwnerId);
        Objects.requireNonNull(caseId);
        Objects.requireNonNull(decisionId);
        Objects.requireNonNull(publicReasonCode);
        Duration duration = Duration.between(appliedAt, expiresAt);
        if (!duration.equals(Duration.ofHours(24)) && !duration.equals(Duration.ofDays(7))) {
            throw NexoraException.validation("durationSeconds", "UNSUPPORTED", "Choose 24 hours or 7 days.");
        }
        // PostgreSQL stores microseconds. Compare exactly at committed storage precision.
        appliedAt = appliedAt.truncatedTo(ChronoUnit.MICROS);
        expiresAt = expiresAt.truncatedTo(ChronoUnit.MICROS);
        Current state = currentForUpdate(communityId);
        if (state == null || state.deleted()) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        if (!expectedOwnerId.equals(state.ownerId())) {
            throw new NexoraException(ErrorCode.CONFLICT, "The community owner has changed. Review the case again.");
        }

        var receipt = receipt(decisionId);
        if (receipt != null) {
            if (!communityId.equals(receipt.communityId()) || !caseId.equals(receipt.caseId())
                    || !appliedAt.equals(receipt.appliedAt()) || !expiresAt.equals(receipt.expiresAt())
                    || !publicReasonCode.name().equals(receipt.publicReasonCode())
                    || (receipt.endedAt() == null && (!decisionId.equals(state.decisionId())
                        || !publicReasonCode.name().equals(state.publicReasonCode())))) {
                throw new NexoraException(ErrorCode.CONFLICT, "The quarantine receipt no longer matches this decision.");
            }
            return false;
        }
        if (state.appliedAt() != null && (state.expiresAt() == null || state.expiresAt().isAfter(appliedAt))) {
            throw new NexoraException(ErrorCode.CONFLICT, "The community already has an active quarantine.");
        }
        if (state.decisionId() != null) {
            // A new approved decision may replace an expired association, never a still-active one.
            endReceipt(communityId, state.caseId(), state.decisionId(), state.expiresAt(), "EXPIRED");
        }

        int inserted = jdbc.update("""
                INSERT INTO communities_quarantine_receipt(decision_id,community_id,case_id,applied_at,expires_at,public_reason_code)
                VALUES (?,?,?,?,?,?) ON CONFLICT (decision_id) DO NOTHING
                """, decisionId, communityId, caseId, Timestamp.from(appliedAt), Timestamp.from(expiresAt),
                publicReasonCode.name());
        if (inserted != 1) {
            throw new NexoraException(ErrorCode.CONFLICT, "This quarantine decision has already been used.");
        }

        int changed = jdbc.update("""
                UPDATE communities_community SET quarantined_at=?, quarantine_case_id=?, quarantine_decision_id=?,
                       quarantine_expires_at=?, quarantine_public_reason_code=?
                 WHERE id=? AND owner_id=? AND deleted_at IS NULL
                """, Timestamp.from(appliedAt), caseId, decisionId, Timestamp.from(expiresAt),
                publicReasonCode.name(), communityId, expectedOwnerId);
        if (changed != 1) {
            throw new NexoraException(ErrorCode.CONFLICT, "The community changed before quarantine was applied.");
        }
        return true;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean reverse(UUID communityId, UUID caseId, UUID decisionId, Instant now) {
        Objects.requireNonNull(communityId);
        Objects.requireNonNull(caseId);
        Objects.requireNonNull(decisionId);
        Current state = currentForUpdate(communityId);
        if (state == null || state.deleted() || !caseId.equals(state.caseId())
                || !decisionId.equals(state.decisionId())) {
            return false;
        }
        boolean expired = !state.expiresAt().isAfter(now);
        endReceipt(communityId, caseId, decisionId, expired ? state.expiresAt() : now,
                expired ? "EXPIRED" : "REVERSED");
        int changed = jdbc.update("""
                UPDATE communities_community SET quarantined_at=NULL, quarantine_case_id=NULL,
                       quarantine_decision_id=NULL, quarantine_expires_at=NULL, quarantine_public_reason_code=NULL
                 WHERE id=? AND deleted_at IS NULL AND quarantine_case_id=? AND quarantine_decision_id=?
                """, communityId, caseId, decisionId);
        if (changed != 1) {
            throw new NexoraException(ErrorCode.CONFLICT, "The community quarantine changed before reversal.");
        }
        return true;
    }

    /**
     * Bounded cleanup for a future expiry worker. Read-time gates must independently honor expiry,
     * so worker latency does not extend a decision. Legacy indefinite quarantines are never touched.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public int expireDue(Instant now, int limit) {
        int bounded = Math.max(1, Math.min(limit, EXPIRY_BATCH_MAX));
        return jdbc.update("""
                WITH due AS (
                    SELECT id, quarantine_decision_id, quarantine_case_id, quarantine_expires_at
                      FROM communities_community
                     WHERE quarantine_decision_id IS NOT NULL AND quarantine_expires_at IS NOT NULL
                       AND quarantine_expires_at <= ?
                     ORDER BY quarantine_expires_at, id LIMIT ? FOR NO KEY UPDATE SKIP LOCKED
                ), ended AS (
                    UPDATE communities_quarantine_receipt r SET ended_at=r.expires_at, end_reason='EXPIRED'
                      FROM due WHERE r.decision_id=due.quarantine_decision_id AND r.community_id=due.id
                        AND r.case_id=due.quarantine_case_id AND r.expires_at=due.quarantine_expires_at
                        AND r.ended_at IS NULL
                    RETURNING r.community_id, r.decision_id
                )
                UPDATE communities_community c SET quarantined_at=NULL, quarantine_case_id=NULL,
                       quarantine_decision_id=NULL, quarantine_expires_at=NULL, quarantine_public_reason_code=NULL
                  FROM ended WHERE c.id=ended.community_id AND c.quarantine_decision_id=ended.decision_id
                """, Timestamp.from(now), bounded);
    }

    private Current currentForUpdate(UUID communityId) {
        return jdbc.query("""
                SELECT owner_id, deleted_at IS NOT NULL AS deleted, quarantined_at, quarantine_case_id,
                       quarantine_decision_id, quarantine_expires_at, quarantine_public_reason_code
                  FROM communities_community WHERE id=? FOR NO KEY UPDATE
                """, (rs, row) -> new Current(rs.getObject("owner_id", UUID.class),
                        rs.getBoolean("deleted"), instant(rs.getTimestamp("quarantined_at")),
                        rs.getObject("quarantine_case_id", UUID.class),
                        rs.getObject("quarantine_decision_id", UUID.class),
                        instant(rs.getTimestamp("quarantine_expires_at")), rs.getString("quarantine_public_reason_code")), communityId).stream()
                .findFirst().orElse(null);
    }

    private Receipt receipt(UUID decisionId) {
        return jdbc.query("""
                SELECT community_id, case_id, applied_at, expires_at, ended_at, public_reason_code
                  FROM communities_quarantine_receipt WHERE decision_id=?
                """, (rs, row) -> new Receipt(rs.getObject("community_id", UUID.class),
                        rs.getObject("case_id", UUID.class), instant(rs.getTimestamp("applied_at")),
                        instant(rs.getTimestamp("expires_at")), instant(rs.getTimestamp("ended_at")), rs.getString("public_reason_code")), decisionId)
                .stream().findFirst().orElse(null);
    }

    private void endReceipt(UUID communityId, UUID caseId, UUID decisionId, Instant endedAt, String reason) {
        int ended = jdbc.update("""
                UPDATE communities_quarantine_receipt SET ended_at=?, end_reason=?
                 WHERE community_id=? AND case_id=? AND decision_id=? AND ended_at IS NULL
                """, Timestamp.from(endedAt), reason, communityId, caseId, decisionId);
        if (ended != 1) {
            throw new NexoraException(ErrorCode.CONFLICT, "The quarantine provenance is no longer active.");
        }
    }

    private static Instant instant(Timestamp value) {
        return value == null ? null : value.toInstant();
    }

    private record Current(UUID ownerId, boolean deleted, Instant appliedAt,
                           UUID caseId, UUID decisionId, Instant expiresAt, String publicReasonCode) {}
    private record Receipt(UUID communityId, UUID caseId, Instant appliedAt, Instant expiresAt, Instant endedAt, String publicReasonCode) {}
}
