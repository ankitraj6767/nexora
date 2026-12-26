package com.nexora.recommendations.infrastructure;

import com.nexora.recommendations.domain.CandidateEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Repository
public interface CandidateRepository extends JpaRepository<CandidateEntity, UUID> {

    /**
     * A viewer's live candidates for one domain, best first.
     *
     * <p>Filters on expiry inside the query rather than leaving it to the caller: a caller that loaded expired rows
     * and then remembered to check would work, and one that forgot would serve a day-old suggestion list. That has
     * to be impossible rather than unlikely.
     */
    @Query("""
            SELECT c FROM CandidateEntity c
             WHERE c.userId = :userId AND c.domain = :domain AND c.expiresAt > :now
             ORDER BY c.score DESC, c.candidateId DESC
            """)
    List<CandidateEntity> findLive(@Param("userId") UUID userId,
                                   @Param("domain") String domain,
                                   @Param("now") Instant now,
                                   Limit limit);

    @Query("SELECT COUNT(c) FROM CandidateEntity c "
            + "WHERE c.userId = :userId AND c.domain = :domain AND c.expiresAt > :now")
    long countLive(@Param("userId") UUID userId,
                   @Param("domain") String domain,
                   @Param("now") Instant now);

    /**
     * Replaces a viewer's set for one domain.
     *
     * <p>A delete followed by an insert rather than an upsert, and the delete is scoped to the one domain. Generation
     * produces a complete set, so anything not in the new set should be gone — an upsert would leave last cycle's
     * candidates behind with stale scores, and they would out-rank the new ones whenever the signal that produced
     * them was strong.
     */
    @Modifying
    @Query(value = "DELETE FROM recommendations_candidate WHERE user_id = :userId AND domain = :domain",
            nativeQuery = true)
    int deleteForDomain(@Param("userId") UUID userId, @Param("domain") String domain);

    /** Deletes only this owner's exact candidate, including stale or expired cache rows. */
    @Modifying
    @Query(value = """
            DELETE FROM recommendations_candidate
             WHERE user_id = :userId AND domain = :domain AND candidate_id = :candidateId
            """, nativeQuery = true)
    int deleteOwnCandidate(@Param("userId") UUID userId, @Param("domain") String domain,
                           @Param("candidateId") UUID candidateId);

    /**
     * Drops expired rows.
     *
     * <p>Bounded per pass. The table is one row per viewer per candidate per domain, so it is the largest
     * cache-shaped table in the database — an unbounded delete would be a long lock on a table the Discover surface
     * reads on every load.
     */
    @Modifying
    @Query(value = """
            DELETE FROM recommendations_candidate
             WHERE id IN (
                SELECT id FROM recommendations_candidate WHERE expires_at < :before
                 ORDER BY expires_at LIMIT :batch
             )
            """, nativeQuery = true)
    int deleteExpired(@Param("before") Instant before, @Param("batch") int batch);

    @Modifying
    @Query(value = "DELETE FROM recommendations_candidate WHERE user_id = :userId", nativeQuery = true)
    int deleteByUser(@Param("userId") UUID userId);

    /**
     * Rows naming this account as a candidate, in any viewer's set.
     *
     * <p>Needed by the erasure path: an erased account must stop being suggested to anybody, and its own rows going
     * is only half of that.
     */
    @Modifying
    @Query(value = "DELETE FROM recommendations_candidate WHERE candidate_id = :candidateId",
            nativeQuery = true)
    int deleteByCandidate(@Param("candidateId") UUID candidateId);

    /**
     * Removes each account from the other's cached candidate sets, in both directions, for a block. Only the account
     * domains can hold the other person's id as a {@code candidate_id}; a post or community by them is filtered at
     * read time and is not keyed by the author here.
     */
    @Modifying
    @Query(value = """
            DELETE FROM recommendations_candidate
             WHERE (user_id = :a AND candidate_id = :b)
                OR (user_id = :b AND candidate_id = :a)
            """, nativeQuery = true)
    int deletePair(@Param("a") UUID a, @Param("b") UUID b);
}
