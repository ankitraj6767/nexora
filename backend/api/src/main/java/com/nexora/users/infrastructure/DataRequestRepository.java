package com.nexora.users.infrastructure;

import com.nexora.users.domain.DataRequestEntity;
import jakarta.persistence.LockModeType;
import org.hibernate.exception.ConstraintViolationException;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface DataRequestRepository extends JpaRepository<DataRequestEntity, UUID> {

    /** The partial unique index from V1083, distinguished from unrelated integrity failures. */
    String OPEN_DELETION_INDEX = "privacy_data_request_one_open_deletion_idx";

    static boolean isOpenDeletionConflict(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof ConstraintViolationException violation
                    && OPEN_DELETION_INDEX.equals(violation.getConstraintName())) {
                return true;
            }
        }
        return false;
    }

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

    /**
     * The owner's cancellation must lock the same row as the deletion worker before inspecting its state.
     * Selection and locking are one read, not a stale read followed by a lock on an already-loaded entity.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.userId = :userId AND r.requestType = 'DELETION'
              AND r.status IN ('RECEIVED', 'VERIFIED', 'IN_PROGRESS')
            ORDER BY r.createdAt DESC
            """)
    List<DataRequestEntity> findOpenDeletionsForUpdate(@Param("userId") UUID userId, Limit limit);

    default Optional<DataRequestEntity> findOpenDeletionForUpdate(UUID userId) {
        return findOpenDeletionsForUpdate(userId, Limit.of(1)).stream().findFirst();
    }

    /** Serialize destructive request claims and state changes across worker and API transactions. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM DataRequestEntity r WHERE r.id = :id")
    Optional<DataRequestEntity> findByIdForUpdate(@Param("id") UUID id);

    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.userId = :userId AND r.requestType = 'EXPORT'
              AND r.status IN ('RECEIVED', 'VERIFIED', 'IN_PROGRESS')
            ORDER BY r.createdAt DESC, r.id DESC
            """)
    List<DataRequestEntity> findOpenExports(@Param("userId") UUID userId, Limit limit);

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
     * Exports that started and did not finish.
     *
     * <p>Necessary because {@link #findDueExports} matches {@code VERIFIED} only, so the moment an export moves to
     * {@code IN_PROGRESS} it leaves that queue. Without this query a pod dying mid-export would strand the request
     * in a state no schedule looks at — the person's row would say "in progress" forever, which is precisely the
     * silent-black-hole failure the export worker was written to end.
     *
     * <p>Safe to restart from the beginning: producing an archive writes nothing to the account, and the object
     * key is derived from the request id, so a second run replaces the first object rather than orphaning it.
     */
    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.requestType = 'EXPORT' AND r.status = 'IN_PROGRESS'
              AND r.startedAt < :stalledBefore
            ORDER BY r.startedAt
            """)
    List<DataRequestEntity> findStalledExports(@Param("stalledBefore") Instant stalledBefore, Limit limit);

    /** One export by id, scoped to its owner, so a foreign request id is indistinguishable from a missing one. */
    @Query("""
            SELECT r FROM DataRequestEntity r
            WHERE r.id = :requestId AND r.userId = :userId AND r.requestType = 'EXPORT'
            """)
    Optional<DataRequestEntity> findOwnExport(@Param("requestId") UUID requestId,
                                              @Param("userId") UUID userId);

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
