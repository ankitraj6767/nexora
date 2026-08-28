package com.nexora.users.infrastructure;

import com.nexora.users.domain.DataRequestEntity;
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
public interface DataRequestRepository extends JpaRepository<DataRequestEntity, UUID> {

    /**
     * An account's open deletion request, if any.
     *
     * <p>There can be at most one that matters, and the query orders by creation so a historical cancelled one
     * cannot shadow a live one. Used both to refuse a duplicate request and to find the thing a cancellation
     * cancels.
     */
    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.userId = :userId AND r.requestType = 'DELETION'
              AND r.status IN ('RECEIVED', 'VERIFIED', 'IN_PROGRESS')
            ORDER BY r.createdAt DESC
            """)
    List<DataRequestEntity> findOpenDeletions(@Param("userId") UUID userId, Limit limit);

    default Optional<DataRequestEntity> findOpenDeletion(UUID userId) {
        return findOpenDeletions(userId, Limit.of(1)).stream().findFirst();
    }

    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.userId = :userId AND r.requestType = 'EXPORT'
            ORDER BY r.createdAt DESC
            """)
    List<DataRequestEntity> findExports(@Param("userId") UUID userId, Limit limit);

    @Query("SELECT r FROM DataRequestEntity r WHERE r.userId = :userId ORDER BY r.createdAt DESC")
    List<DataRequestEntity> findAllForUser(@Param("userId") UUID userId, Limit limit);

    /**
     * Deletion requests whose grace period has elapsed.
     *
     * <p>The queue the saga works. Ordered by grace end so the longest-waiting goes first — somebody who asked
     * thirty days ago has waited long enough, and letting a newer request overtake would mean the promise
     * "thirty days" is not the promise being kept.
     */
    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.requestType = 'DELETION' AND r.status = 'VERIFIED'
              AND r.graceEndsAt <= :now
            ORDER BY r.graceEndsAt
            """)
    List<DataRequestEntity> findDueDeletions(@Param("now") Instant now, Limit limit);

    /**
     * Exports waiting to be produced.
     *
     * <p>Separate from the deletion queue because the two have nothing in common operationally: an export is a
     * read that produces a file, and a deletion is a nine-step destructive saga. Sharing a worker would mean a
     * slow export delaying somebody's deletion.
     */
    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.requestType = 'EXPORT' AND r.status = 'VERIFIED'
            ORDER BY r.createdAt
            """)
    List<DataRequestEntity> findDueExports(Limit limit);

    /**
     * Deletions that started and did not finish.
     *
     * <p>The saga is resumable, so a crash mid-deletion leaves a row in {@code IN_PROGRESS} that must be picked
     * up again rather than abandoned. A half-deleted account is the worst state to leave anybody in: some of
     * their data is gone, they cannot sign in, and nothing is going to finish the job.
     */
    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.requestType = 'DELETION' AND r.status = 'IN_PROGRESS'
              AND r.startedAt < :stalledBefore
            ORDER BY r.startedAt
            """)
    List<DataRequestEntity> findStalledDeletions(@Param("stalledBefore") Instant stalledBefore,
                                                 Limit limit);

    /** Expired export archives, so the objects can be removed from storage. */
    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.requestType = 'EXPORT' AND r.exportObjectKey IS NOT NULL
              AND r.exportExpiresAt IS NOT NULL AND r.exportExpiresAt <= :now
            ORDER BY r.exportExpiresAt
            """)
    List<DataRequestEntity> findExpiredExports(@Param("now") Instant now, Limit limit);
}
