package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.DecisionEntity;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface DecisionRepository extends JpaRepository<DecisionEntity, UUID> {

    /** The shared serialization point for confirmation and appeal reversal. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT d FROM DecisionEntity d WHERE d.id = :decisionId")
    Optional<DecisionEntity> findByIdForUpdate(@Param("decisionId") UUID decisionId);


    /**
     * Minimal original-decision projection used for the appeal queue. Appellant and decider ids are needed
     * only to enforce reviewer independence; never load the private rationale or evidence for this read.
     */
    @Query("""
            SELECT d.id AS decisionId, d.caseId AS caseId, d.subjectUserId AS subjectUserId,
                   d.decidedBy AS decidedBy, d.action AS action, d.policyRule AS policyRule,
                   d.durationSeconds AS durationSeconds, d.communityEnforcementVersion AS communityEnforcementVersion,
                   d.confirmedBy AS confirmedBy
            FROM DecisionEntity d WHERE d.id IN :decisionIds
            """)
    List<AppealReviewRow> findAppealReviewRows(@Param("decisionIds") Collection<UUID> decisionIds);

    interface AppealReviewRow {
        UUID getDecisionId();
        UUID getCaseId();
        UUID getSubjectUserId();
        UUID getDecidedBy();
        String getAction();
        String getPolicyRule();
        Integer getDurationSeconds();
        Short getCommunityEnforcementVersion();
        UUID getConfirmedBy();
    }

    /**
     * A MODIFIED appeal leaves one original awaiting an append-only, lesser replacement. Derive it from
     * persisted appeal/reversal state, not the caller's optional supersedes id or the transient case status.
     * A normal queue claim changes REOPENED to IN_REVIEW, but may never remove this restriction.
     */
    @Query("""
            SELECT d FROM DecisionEntity d, AppealEntity a
            WHERE d.caseId = :caseId AND d.reversedAt IS NOT NULL
              AND a.id = d.reversedByAppealId AND a.decisionId = d.id
              AND a.status = 'DECIDED' AND a.outcome = 'MODIFIED'
              AND NOT EXISTS (SELECT r.id FROM DecisionEntity r
                              WHERE r.caseId = :caseId AND r.supersedesDecisionId = d.id
                                AND r.createdAt >= d.reversedAt)
            ORDER BY d.createdAt DESC, d.id DESC
            """)
    List<DecisionEntity> findPendingAppealCorrections(@Param("caseId") UUID caseId);

    @Query("SELECT d FROM DecisionEntity d WHERE d.caseId = :caseId ORDER BY d.createdAt DESC")
    List<DecisionEntity> findByCase(@Param("caseId") UUID caseId);

    /**
     * The decisions a user may appeal.
     *
     * <p>Newest first, and never a reversed one. A reversed decision has nothing left to appeal — it has
     * already been undone — so offering one would produce an appeal whose only possible outcome is
     * {@code INVALID}, which wastes the appellant's hope and a reviewer's time.
     */
    @Query("""
            SELECT d FROM DecisionEntity d
            WHERE d.subjectUserId = :userId AND d.reversedAt IS NULL
            ORDER BY d.createdAt DESC
            """)
    List<DecisionEntity> findAppealableFor(@Param("userId") UUID userId, Limit limit);

    /**
     * How many decisions a reviewer has made in a window.
     *
     * <p>Feeds the review-rate ceiling. The ceiling exists for the reviewer rather than for us: sustained
     * high-volume moderation of graphic content is harmful, and a queue that will always give somebody another
     * case will let them keep going.
     */
    @Query("""
            SELECT COUNT(d) FROM DecisionEntity d
            WHERE d.decidedBy = :reviewerId AND d.createdAt >= :since
            """)
    long countByReviewerSince(@Param("reviewerId") UUID reviewerId, @Param("since") Instant since);

    /**
     * Severe decisions still awaiting a second approver.
     *
     * <p>Surfaced rather than only logged, because "a permanent ban has been in force for six hours and nobody
     * has confirmed it" is invisible from the outside: the ban works, the person is gone, and the control that
     * was supposed to catch a mistake never ran.
     */
    @Query("""
            SELECT d FROM DecisionEntity d
            WHERE d.confirmedAt IS NULL
              AND (d.action IN ('PERMANENT_BAN', 'LAW_ENFORCEMENT_REFERRAL')
                   OR (:allowCommunity = true AND d.action = 'COMMUNITY_QUARANTINE' AND d.communityEnforcementVersion = 1))
              AND d.reversedAt IS NULL
              AND d.decidedBy <> :reviewerId
              AND (d.subjectUserId IS NULL OR d.subjectUserId <> :reviewerId)
              AND EXISTS (SELECT c.id FROM CaseEntity c WHERE c.id = d.caseId
                          AND c.queueName NOT IN :deniedQueues
                          AND c.reason NOT IN :excludedReasons
                          AND (c.subjectUserId IS NULL OR c.subjectUserId <> :reviewerId))
              AND NOT EXISTS (SELECT r.id FROM ReportEntity r
                              WHERE r.caseId = d.caseId AND r.reporterId = :reviewerId)
              AND NOT EXISTS (SELECT r.id FROM ReportEntity r
                              WHERE r.caseId = d.caseId AND r.reason IN :excludedReasons)
            ORDER BY d.createdAt
            """)
    List<DecisionEntity> findAwaitingConfirmation(@Param("allowCommunity") boolean allowCommunity,
                                                   @Param("reviewerId") UUID reviewerId,
                                                   @Param("deniedQueues") java.util.Collection<String> deniedQueues,
                                                   @Param("excludedReasons") java.util.Collection<String> excludedReasons,
                                                   Limit limit);

    @Query("""
            SELECT COUNT(d) FROM DecisionEntity d
            WHERE d.reversedAt IS NOT NULL AND d.createdAt >= :since
            """)
    long countReversedSince(@Param("since") Instant since);

    @Query("SELECT COUNT(d) FROM DecisionEntity d WHERE d.createdAt >= :since")
    long countSince(@Param("since") Instant since);

    /**
     * Decisions against an account that are in effect: not NO_ACTION, not reversed on appeal, and — for the two
     * severe actions — confirmed by the second approver, since an unconfirmed ban has not happened.
     */
    @Query("""
            SELECT COUNT(d) FROM DecisionEntity d
            WHERE d.subjectUserId = :userId
              AND d.reversedAt IS NULL
              AND d.action <> 'NO_ACTION'
              AND (d.action NOT IN ('PERMANENT_BAN', 'LAW_ENFORCEMENT_REFERRAL') OR d.confirmedAt IS NOT NULL)
              AND d.createdAt >= :since
            """)
    long countUpheldAgainstSince(@Param("userId") UUID userId, @Param("since") Instant since);
}
