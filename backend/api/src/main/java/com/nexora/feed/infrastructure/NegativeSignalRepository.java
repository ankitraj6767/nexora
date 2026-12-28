package com.nexora.feed.infrastructure;

import com.nexora.feed.domain.NegativeSignalEntity;
import com.nexora.feed.domain.NegativeSignalEntity.Signal;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface NegativeSignalRepository extends JpaRepository<NegativeSignalEntity, UUID> {

    /** Post ids this viewer has hidden outright. Hard filter. */
    @Query("""
            SELECT s.postId FROM NegativeSignalEntity s
             WHERE s.userId = :userId
               AND s.signal = :hidePost
               AND s.postId IS NOT NULL
            """)
    List<UUID> hiddenPostIds(@Param("userId") UUID userId, @Param("hidePost") Signal hidePost);

    default List<UUID> hiddenPostIds(UUID userId) {
        return hiddenPostIds(userId, Signal.HIDE_POST);
    }

    /** Authors this viewer has hidden from their feed. Hard filter, distinct from a mute or a block. */
    @Query("""
            SELECT DISTINCT s.authorId FROM NegativeSignalEntity s
             WHERE s.userId = :userId
               AND s.signal = :hideAuthor
               AND s.authorId IS NOT NULL
            """)
    List<UUID> hiddenAuthorIds(@Param("userId") UUID userId, @Param("hideAuthor") Signal hideAuthor);

    default List<UUID> hiddenAuthorIds(UUID userId) {
        return hiddenAuthorIds(userId, Signal.HIDE_AUTHOR);
    }

    /**
     * How many recent {@code NOT_INTERESTED} signals this viewer has left against each of these authors.
     *
     * <p>Time-bounded on purpose: the signal decays, so a tap eighteen months ago must not still be
     * suppressing an author the viewer has since engaged with. Returns {@code [authorId, count]} pairs.
     */
    @Query(value = """
            SELECT author_id, COUNT(*)
              FROM feed_negative_signal
             WHERE user_id = :userId
               AND signal = 'NOT_INTERESTED'
               AND author_id IN (:authorIds)
               AND created_at > :since
             GROUP BY author_id
            """, nativeQuery = true)
    List<Object[]> notInterestedCounts(@Param("userId") UUID userId,
                                       @Param("authorIds") Collection<UUID> authorIds,
                                       @Param("since") Instant since);

    /** Serialize repeat decisions for the same viewer and post within the current transaction. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(
                concat('nexora:feed:not-interested:v1:', CAST(:userId AS text), ':', CAST(:postId AS text)), 0))
            """, nativeQuery = true)
    Integer lockNotInterested(@Param("userId") UUID userId, @Param("postId") UUID postId);

    boolean existsByUserIdAndSignalAndPostIdAndCreatedAtAfter(UUID userId, Signal signal,
                                                             UUID postId, Instant since);

    boolean existsByUserIdAndSignalAndPostId(UUID userId, Signal signal, UUID postId);

    boolean existsByUserIdAndSignalAndAuthorId(UUID userId, Signal signal, UUID authorId);

    @Query("""
            SELECT s FROM NegativeSignalEntity s
             WHERE s.userId = :userId
             ORDER BY s.createdAt DESC
            """)
    List<NegativeSignalEntity> findRecent(@Param("userId") UUID userId, Limit limit);
}
