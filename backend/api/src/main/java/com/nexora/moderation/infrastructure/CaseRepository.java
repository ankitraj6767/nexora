package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.CaseEntity;
import jakarta.persistence.LockModeType;
import jakarta.persistence.QueryHint;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface CaseRepository extends JpaRepository<CaseEntity, UUID> {

    /** Serializes the case decision and a successful appeal reopening the same case. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT c FROM CaseEntity c WHERE c.id = :caseId")
    Optional<CaseEntity> findByIdForUpdate(@Param("caseId") UUID caseId);

    /**
     * Current direct evidence scope, not a claim. A shared row lock serializes with report attachment,
     * claim/release and decisions while the authorized primary transaction builds its response.
     */
    @Lock(LockModeType.PESSIMISTIC_READ)
    @Query("SELECT c FROM CaseEntity c WHERE c.id = :caseId")
    Optional<CaseEntity> findByIdForReadScope(@Param("caseId") UUID caseId);


    /**
     * Claims the next case from a queue. <b>The most important query in this module.</b>
     *
     * <p>{@code PESSIMISTIC_WRITE} with {@code SKIP_LOCKED} (the {@code -2} lock timeout hint) is what makes
     * it impossible for two moderators to hold the same case. Without the skip, the second moderator blocks
     * on the first's row and then receives the case the first is already working — two people reviewing the
     * same content, reaching possibly different conclusions, one of them wasting their time.
     *
     * <p>Ordering matches {@code moderation_case_claim_rank_idx} (V1076) exactly, so this is an index scan.
     * That is not an optimisation: under lock, a sequential scan means every moderator's "next case" click
     * serialises behind every other one.
     *
     * <p>The ordering itself encodes policy. {@code escalation_rank ASC} puts {@code IMMEDIATE} (rank 0) first
     * unconditionally, ahead of any priority score, because a triage heuristic must never be able to delay a
     * child-safety case. Then priority, then the SLA deadline — so a case about to breach beats a newer one
     * with the same score — then age, then id. The rank is a generated column, not {@code escalation_flag DESC}:
     * the flag is text and {@code 'NONE' > 'IMMEDIATE'}, so sorting it put ordinary cases first. {@link #peekQueue}
     * and {@code ModerationQueryStore}'s queue pages use this exact order, so a peek shows what a claim hands over.
     *
     * @param reviewerId authenticated reviewer; their own subject/reporter conflicts never enter this queue result
     * @param excludedReasons reasons the reviewer has opted out of. Applied <b>in the predicate</b>, so an
     *                        opted-out reviewer never sees the case at all — not even a redacted title.
     *                        Filtering after the fetch would mean the row was read, logged and possibly
     *                        rendered before being dropped
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("""
            SELECT c FROM CaseEntity c
            WHERE c.queueName = :queueName
              AND c.status IN ('OPEN', 'REOPENED')
              AND c.reason NOT IN :excludedReasons
              AND (c.subjectUserId IS NULL OR c.subjectUserId <> :reviewerId)
              AND NOT EXISTS (SELECT r.id FROM ReportEntity r
                              WHERE r.caseId = c.id AND r.reporterId = :reviewerId)
              AND NOT EXISTS (SELECT opted.id FROM ReportEntity opted
                              WHERE opted.caseId = c.id AND opted.reason IN :excludedReasons)
            ORDER BY c.escalationRank ASC, c.priorityScore DESC, c.slaDeadline ASC, c.createdAt ASC, c.id ASC
            """)
    List<CaseEntity> claimNext(@Param("queueName") String queueName,
                              @Param("reviewerId") UUID reviewerId,
                              @Param("excludedReasons") java.util.Collection<String> excludedReasons,
                              Limit limit);

    /**
     * The queue as a reviewer sees it, without claiming anything.
     *
     * <p>Separate from {@link #claimNext} because reading a queue and taking a case are different actions with
     * different consequences. A shared "peek then claim" would either lock rows for anybody who looked, or
     * hand out a case id that somebody else has already taken by the time it is used.
     */
    @Query("""
            SELECT c FROM CaseEntity c
            WHERE c.queueName = :queueName
              AND c.status IN ('OPEN', 'REOPENED')
              AND c.reason NOT IN :excludedReasons
              AND (c.subjectUserId IS NULL OR c.subjectUserId <> :reviewerId)
              AND NOT EXISTS (SELECT r.id FROM ReportEntity r
                              WHERE r.caseId = c.id AND r.reporterId = :reviewerId)
              AND NOT EXISTS (SELECT opted.id FROM ReportEntity opted
                              WHERE opted.caseId = c.id AND opted.reason IN :excludedReasons)
            ORDER BY c.escalationRank ASC, c.priorityScore DESC, c.slaDeadline ASC, c.createdAt ASC, c.id ASC
            """)
    List<CaseEntity> peekQueue(@Param("queueName") String queueName,
                              @Param("reviewerId") UUID reviewerId,
                              @Param("excludedReasons") java.util.Collection<String> excludedReasons,
                              Limit limit);

    /**
     * Serializes case creation for one canonical target even when no case row exists yet. A row lock
     * cannot lock absence. Call this in the same transaction, before checking for duplicate reports or
     * finding/creating the open case. Both user reports and staff-raised cases use this exact namespace.
     *
     * <p>The keyed transaction-scoped lock releases automatically on commit/rollback. A hash collision
     * can only serialize unrelated targets, never make their lookup or case identities equal.
     */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:moderation-case-target:v1:', :targetType, ':',
                                        CAST(:targetId AS text)), 0))
            """, nativeQuery = true)
    int lockTargetCase(@Param("targetType") String targetType, @Param("targetId") UUID targetId);

    /**
     * An existing open case for the same target, so reports join rather than multiply.
     *
     * <p>The caller acquires {@link #lockTargetCase} first to serialize the missing-row case. The row lock
     * below then protects a present case's owner, status and triage state against claim/decision writes.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            SELECT c FROM CaseEntity c
            WHERE c.targetType = :targetType AND c.targetId = :targetId
              AND c.status IN ('OPEN', 'IN_REVIEW', 'REOPENED')
            ORDER BY c.createdAt
            """)
    List<CaseEntity> findOpenForTarget(@Param("targetType") String targetType,
                                       @Param("targetId") UUID targetId,
                                       Limit limit);

    default Optional<CaseEntity> findOpenForTarget(String targetType, UUID targetId) {
        return findOpenForTarget(targetType, targetId, Limit.of(1)).stream().findFirst();
    }

    /**
     * Only an existence result, using the current reviewer's own id. A withdrawn report still constitutes
     * involvement; withdrawal does not erase the report or remove a conflict of interest.
     */
    @Query("""
            SELECT CASE WHEN COUNT(r) > 0 THEN true ELSE false END FROM ReportEntity r
            WHERE r.caseId = :caseId AND r.reporterId = :reviewerId
            """)
    boolean hasReporterConflict(@Param("caseId") UUID caseId, @Param("reviewerId") UUID reviewerId);

    /** An attached report may have a different reason from the case's original reason. */
    @Query("""
            SELECT CASE WHEN COUNT(r) > 0 THEN true ELSE false END FROM ReportEntity r
            WHERE r.caseId = :caseId AND r.reason IN :excludedReasons
            """)
    boolean hasOptedOutReport(@Param("caseId") UUID caseId,
                              @Param("excludedReasons") java.util.Collection<String> excludedReasons);

    /** The reviewer's own current claims, excluding opted-out categories before projection. */
    @Query("SELECT c FROM CaseEntity c WHERE c.assigneeId = :reviewerId AND c.status = 'IN_REVIEW' "
            + "AND c.reason NOT IN :excludedReasons "
            + "AND NOT EXISTS (SELECT r.id FROM ReportEntity r WHERE r.caseId = c.id "
            + "AND r.reason IN :excludedReasons) ORDER BY c.slaDeadline")
    List<CaseEntity> findClaimedBy(@Param("reviewerId") UUID reviewerId,
                                  @Param("excludedReasons") java.util.Collection<String> excludedReasons);

    /**
     * Cases whose lock has expired.
     *
     * <p>Reclaimed by the reaper rather than left indefinitely. A moderator who closes their laptop mid-case
     * would otherwise hold it forever, and the case would sit at the top of the queue invisible to everybody —
     * the worst kind of backlog, because the queue depth metric looks fine.
     */
    // Skip in-flight case writes rather than reopening one just decided or racing a fresh claim.
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("SELECT c FROM CaseEntity c WHERE c.status = 'IN_REVIEW' AND c.lockExpiresAt <= :now "
            + "ORDER BY c.lockExpiresAt, c.id")
    List<CaseEntity> findStaleLocks(@Param("now") Instant now, Limit limit);

    /** An account's case history, for the reviewer's context panel. */
    @Query("SELECT c FROM CaseEntity c WHERE c.subjectUserId = :userId ORDER BY c.createdAt DESC")
    List<CaseEntity> findBySubject(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT COUNT(c) FROM CaseEntity c
            WHERE c.queueName = :queueName AND c.status IN ('OPEN', 'REOPENED')
            """)
    long countOpenInQueue(@Param("queueName") String queueName);

    @Query("""
            SELECT COUNT(c) FROM CaseEntity c
            WHERE c.status IN ('OPEN', 'IN_REVIEW', 'REOPENED') AND c.slaDeadline < :now
            """)
    long countOverdue(@Param("now") Instant now);

    /**
     * Visible queue depths in one query, scoped to the same reviewer as peek/claim.
     *
     * <p>Grouped rather than one count per queue: there are twelve queues and a dashboard that polls would
     * otherwise issue twelve queries every refresh.
     */
    @Query("""
            SELECT c.queueName AS queueName, COUNT(c) AS depth,
                   SUM(CASE WHEN c.slaDeadline < :now THEN 1 ELSE 0 END) AS overdue
            FROM CaseEntity c
            WHERE c.status IN ('OPEN', 'REOPENED')
              AND c.queueName NOT IN :excludedQueues
              AND c.reason NOT IN :excludedReasons
              AND (c.subjectUserId IS NULL OR c.subjectUserId <> :reviewerId)
              AND NOT EXISTS (SELECT r.id FROM ReportEntity r
                              WHERE r.caseId = c.id AND r.reporterId = :reviewerId)
              AND NOT EXISTS (SELECT opted.id FROM ReportEntity opted
                              WHERE opted.caseId = c.id AND opted.reason IN :excludedReasons)
            GROUP BY c.queueName
            """)
    List<QueueDepth> queueDepths(@Param("now") Instant now,
                                 @Param("reviewerId") UUID reviewerId,
                                 @Param("excludedReasons") java.util.Collection<String> excludedReasons,
                                 @Param("excludedQueues") java.util.Collection<String> excludedQueues);

    interface QueueDepth {
        String getQueueName();

        long getDepth();

        long getOverdue();
    }
}
