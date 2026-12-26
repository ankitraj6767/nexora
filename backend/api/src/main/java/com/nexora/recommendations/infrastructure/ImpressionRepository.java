package com.nexora.recommendations.infrastructure;

import com.nexora.recommendations.domain.ImpressionEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface ImpressionRepository extends JpaRepository<ImpressionEntity, UUID> {

    /**
     * Candidates this viewer has dismissed in one domain.
     *
     * <p>Read by the generator to suppress them. The whole reason "not interested" is a control rather than a
     * card-hiding animation: without this read-back the same suggestion returns on the next cache refresh.
     *
     * <p>Unbounded in time deliberately. A dismissal does not expire — somebody who said they were not interested in
     * an account last year has not become interested by the passage of time, and re-suggesting it would read as the
     * product forgetting. The set is bounded by {@code limit} instead, which is a size bound rather than a recency
     * one.
     */
    @Query("""
            SELECT i.candidateId FROM ImpressionEntity i
             WHERE i.userId = :userId AND i.domain = :domain AND i.outcome = 'DISMISSED'
             ORDER BY i.createdAt DESC
            """)
    List<UUID> findDismissed(@Param("userId") UUID userId,
                             @Param("domain") String domain,
                             Limit limit);

    /** Exact suppression for a bounded candidate page; never scan a viewer's entire history in Java. */
    @Query("""
            SELECT DISTINCT i.candidateId FROM ImpressionEntity i
             WHERE i.userId = :userId AND i.domain IN :domains AND i.outcome = 'DISMISSED'
               AND i.candidateId IN :candidateIds
            """)
    List<UUID> findDismissedAmong(@Param("userId") UUID userId,
                                  @Param("domains") Collection<String> domains,
                                  @Param("candidateIds") Collection<UUID> candidateIds);

    /**
     * Candidates shown recently, so a refresh does not repeat the same faces.
     *
     * <p>Time-bounded, unlike dismissals: something shown and ignored is not rejected, so it may reappear — just
     * not immediately. The window is the caller's, because it differs by domain.
     */
    @Query("""
            SELECT i.candidateId FROM ImpressionEntity i
             WHERE i.userId = :userId AND i.domain = :domain AND i.createdAt >= :since
             ORDER BY i.createdAt DESC
            """)
    List<UUID> findRecentlyShown(@Param("userId") UUID userId,
                                 @Param("domain") String domain,
                                 @Param("since") Instant since,
                                 Limit limit);

    @Query("""
            SELECT i FROM ImpressionEntity i
             WHERE i.userId = :userId AND i.domain = :domain AND i.candidateId = :candidateId
             ORDER BY i.createdAt DESC, i.id DESC
            """)
    List<ImpressionEntity> findFor(@Param("userId") UUID userId,
                                   @Param("domain") String domain,
                                   @Param("candidateId") UUID candidateId,
                                   Limit limit);

    default Optional<ImpressionEntity> findLatest(UUID userId, String domain, UUID candidateId) {
        return findFor(userId, domain, candidateId, Limit.of(1)).stream().findFirst();
    }

    /**
     * Accept and dismiss counts per domain over a window.
     *
     * <p>The evaluation query. Returns three columns — domain, outcome, count — rather than a pivoted row, because a
     * pivot would need a new column for every future outcome and this way a new one appears in the result
     * automatically.
     */
    @Query("""
            SELECT i.domain, i.outcome, COUNT(i) FROM ImpressionEntity i
             WHERE i.createdAt >= :since
             GROUP BY i.domain, i.outcome
            """)
    List<Object[]> countByDomainAndOutcome(@Param("since") Instant since);

    @Modifying
    @Query(value = """
            DELETE FROM recommendations_impression
             WHERE id IN (
                SELECT id FROM recommendations_impression
                 WHERE created_at < :before AND outcome <> 'DISMISSED'
                 ORDER BY created_at LIMIT :batch
             )
            """, nativeQuery = true)
    int deleteOldNonDismissals(@Param("before") Instant before, @Param("batch") int batch);

    @Modifying
    @Query(value = "DELETE FROM recommendations_impression WHERE user_id = :userId", nativeQuery = true)
    int deleteByUser(@Param("userId") UUID userId);

    @Modifying
    @Query(value = "DELETE FROM recommendations_impression WHERE candidate_id = :candidateId",
            nativeQuery = true)
    int deleteByCandidate(@Param("candidateId") UUID candidateId);
}
