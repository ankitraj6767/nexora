package com.nexora.feed.infrastructure;

import com.nexora.feed.domain.PullAuthorEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface PullAuthorRepository extends JpaRepository<PullAuthorEntity, PullAuthorEntity.Key> {

    /**
     * Records a pull author for a batch of viewers.
     *
     * <p>{@code ON CONFLICT DO NOTHING} for the same reason the timeline fan-out has it: the drain worker
     * delivers at least once, and a duplicate must be a no-op rather than a constraint violation that jams the
     * queue.
     */
    @Modifying
    @Query(value = """
            INSERT INTO feed_pull_author (user_id, author_id, created_at)
            SELECT unnest(CAST(:userIds AS uuid[])), :authorId, now()
            ON CONFLICT (user_id, author_id) DO NOTHING
            """, nativeQuery = true)
    int registerFor(@Param("userIds") UUID[] userIds, @Param("authorId") UUID authorId);

    @Query("SELECT p.authorId FROM PullAuthorEntity p WHERE p.userId = :userId")
    List<UUID> findAuthorIds(@Param("userId") UUID userId);

    @Modifying
    @Query("DELETE FROM PullAuthorEntity p WHERE p.userId = :userId AND p.authorId = :authorId")
    int delete(@Param("userId") UUID userId, @Param("authorId") UUID authorId);
}
