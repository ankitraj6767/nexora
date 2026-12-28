package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.PollEntity;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface PollRepository extends JpaRepository<PollEntity, UUID> {

    @Query("SELECT p FROM PollEntity p WHERE p.postId = :postId")
    Optional<PollEntity> findByPostId(@Param("postId") UUID postId);

    /**
     * One scalar snapshot of each requested poll, its ordered options and the current viewer's ballot.
     * A concurrent committed vote cannot split headcount, option counts and selection across statements.
     * The option and ballot joins preserve zero-option rows and anonymous readers.
     */
    @Query("""
            SELECT new com.nexora.posts.infrastructure.PollReadRow(
                p.postId, p.id, p.question, p.multipleChoice, p.closesAt, p.totalVotes,
                o.id, o.label, o.voteCount, CASE WHEN v.voterId IS NULL THEN false ELSE true END)
            FROM PollEntity p
            LEFT JOIN PollOptionEntity o ON o.pollId = p.id
            LEFT JOIN PollVoteEntity v ON v.pollId = p.id AND v.optionId = o.id AND v.voterId = :viewerId
            WHERE p.postId IN :postIds
            ORDER BY p.postId, o.sortOrder, o.id
            """)
    List<PollReadRow> readSnapshots(@Param("postIds") Collection<UUID> postIds,
                                    @Param("viewerId") UUID viewerId);

    /** Polls for a page of posts, so the feed hydrates in one query rather than one per post. */
    @Query("SELECT p FROM PollEntity p WHERE p.postId IN :postIds")
    List<PollEntity> findByPostIdIn(@Param("postIds") Collection<UUID> postIds);

    /**
     * Loads a poll with a write lock, for the single-choice vote path.
     *
     * <p>{@code PESSIMISTIC_WRITE} on the poll row is what makes "has this person already voted?" safe. The
     * check and the insert are two statements, and between them a second request from the same person — a
     * double tap, or a client retry after a timeout it never saw the answer to — can pass the same check.
     * Without the lock the result is two rows for one voter and a poll whose option percentages sum past
     * 100%, which is both wrong and obviously wrong to anybody looking at it.
     *
     * <p>The cost is real and worth naming: voters on one poll serialise. For a viral single-choice poll that
     * is a throughput ceiling on a single row. It is the right trade at this stage — the alternative is a
     * schema migration for a partial unique index (see {@code PollVoteEntity}) — and it applies only to
     * single-choice polls, because a multiple-choice poll needs no such uniqueness and takes no lock.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM PollEntity p WHERE p.id = :id")
    Optional<PollEntity> findByIdForUpdate(@Param("id") UUID id);

    /**
     * Moves the distinct-voter count atomically.
     *
     * <p>Native rather than through the entity even though the vote path already holds a lock for
     * single-choice polls, because the multiple-choice path deliberately does not — and a read-modify-write
     * there would lose concurrent votes.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
            UPDATE posts_poll
               SET total_votes = GREATEST(0, total_votes + :delta)
             WHERE id = :pollId
            """, nativeQuery = true)
    int adjustTotalVotes(@Param("pollId") UUID pollId, @Param("delta") int delta);
}
