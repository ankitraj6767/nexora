package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.ReportEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface ReportRepository extends JpaRepository<ReportEntity, UUID> {

    /**
     * This reporter's existing report on this target, if any.
     *
     * <p>Backs the {@code ALREADY_REPORTED} response. The unique constraint would catch a duplicate anyway,
     * but catching it here means the reporter gets a clear answer instead of a constraint violation surfacing
     * as a 500 — and it means we can tell them we already have their report rather than that something went
     * wrong.
     */
    @Query("""
            SELECT r FROM ReportEntity r
            WHERE r.reporterId = :reporterId AND r.targetType = :targetType AND r.targetId = :targetId
            """)
    Optional<ReportEntity> findByReporterAndTarget(@Param("reporterId") UUID reporterId,
                                                   @Param("targetType") String targetType,
                                                   @Param("targetId") UUID targetId);

    @Query("SELECT r FROM ReportEntity r WHERE r.caseId = :caseId ORDER BY r.createdAt")
    List<ReportEntity> findByCase(@Param("caseId") UUID caseId);

    /**
     * The reporter's own reports, first page.
     *
     * <h2>Why first page and next page are separate queries</h2>
     * The obvious single query — {@code AND (:before IS NULL OR r.createdAt < :before)} — does not work on
     * PostgreSQL. The driver sends an untyped null and the server refuses with <em>"could not determine data
     * type of parameter"</em>, so the endpoint returns 500 for every first page and works for every subsequent
     * one. {@code PostRepository} carries the same split for the same reason; this repository was written with
     * the combined form and reproduced the defect exactly.
     */
    @Query("""
            SELECT r FROM ReportEntity r
            WHERE r.reporterId = :reporterId
            ORDER BY r.createdAt DESC
            """)
    List<ReportEntity> findByReporterFirstPage(@Param("reporterId") UUID reporterId, Limit limit);

    @Query("""
            SELECT r FROM ReportEntity r
            WHERE r.reporterId = :reporterId AND r.createdAt < :before
            ORDER BY r.createdAt DESC
            """)
    List<ReportEntity> findByReporterAfter(@Param("reporterId") UUID reporterId,
                                           @Param("before") Instant before,
                                           Limit limit);

    /** Dispatches on the cursor so callers do not repeat the branch. */
    default List<ReportEntity> findByReporter(UUID reporterId, Instant before, Limit limit) {
        return before == null
                ? findByReporterFirstPage(reporterId, limit)
                : findByReporterAfter(reporterId, before, limit);
    }

    /**
     * Distinct reporters on a case.
     *
     * <p>Counted rather than incremented, because the case's own counter can drift if an event is replayed and
     * because withdrawn reports must stop counting toward priority. Reporters, not reports — one person
     * reporting ten times is one voice.
     */
    @Query("""
            SELECT COUNT(DISTINCT r.reporterId) FROM ReportEntity r
            WHERE r.caseId = :caseId AND r.withdrawnAt IS NULL
            """)
    long countDistinctReporters(@Param("caseId") UUID caseId);

    /**
     * How many reports this account has filed recently, and how many were actioned.
     *
     * <p>The input to reporter credibility. A reporter whose reports are consistently actioned should move
     * cases up the queue; one whose reports are consistently dismissed should not. Note the deliberate
     * asymmetry in how this is used: credibility can raise priority and low credibility routes to a slower
     * queue, but neither ever <em>rejects</em> a report — a person with a bad history who is being genuinely
     * harassed still needs to be heard.
     */
    @Query("""
            SELECT COUNT(r) FROM ReportEntity r
            WHERE r.reporterId = :reporterId AND r.createdAt >= :since
            """)
    long countRecentByReporter(@Param("reporterId") UUID reporterId,
                               @Param("since") Instant since);

    @Query("""
            SELECT COUNT(r) FROM ReportEntity r
            WHERE r.reporterId = :reporterId AND r.withdrawnAt IS NOT NULL AND r.createdAt >= :since
            """)
    long countRecentWithdrawnByReporter(@Param("reporterId") UUID reporterId,
                                        @Param("since") Instant since);

    /** Reports about one account, for the reviewer's context panel. */
    @Query("""
            SELECT COUNT(DISTINCT r.reporterId) FROM ReportEntity r
            WHERE r.targetUserId = :userId AND r.withdrawnAt IS NULL AND r.createdAt >= :since
            """)
    long countDistinctReportersAgainst(@Param("userId") UUID userId,
                                       @Param("since") Instant since);
}
