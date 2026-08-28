package com.nexora.search.infrastructure;

import com.nexora.search.domain.RecentQueryEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface RecentQueryRepository
        extends JpaRepository<RecentQueryEntity, RecentQueryEntity.Key> {

    @Query("""
            SELECT r FROM RecentQueryEntity r
            WHERE r.userId = :userId
            ORDER BY r.searchedAt DESC
            """)
    List<RecentQueryEntity> findRecent(@Param("userId") UUID userId, Limit limit);

    /**
     * Deletes everything outside the newest {@code keep} entries for one user.
     *
     * <p>Needed because the primary key is {@code (user_id, query)}, so distinct searches accumulate with
     * nothing to remove them: a person who searches a thousand different terms ends up with a thousand rows
     * behind a list that shows ten. "Keep the newest N" is not expressible as a constraint, so it is enforced
     * on write.
     *
     * <p>Written as a subquery with its own ordering rather than a join, because the set to keep is defined by
     * rank and PostgreSQL will not let a {@code DELETE} carry an {@code ORDER BY} of its own.
     */
    @Modifying
    @Query(value = """
            DELETE FROM search_recent_query
            WHERE user_id = CAST(:userId AS uuid)
              AND query NOT IN (
                    SELECT query FROM search_recent_query
                    WHERE user_id = CAST(:userId AS uuid)
                    ORDER BY searched_at DESC
                    LIMIT :keep
              )
            """, nativeQuery = true)
    int pruneToNewest(@Param("userId") String userId, @Param("keep") int keep);

    /**
     * Clears one person's search history.
     *
     * <p>A first-class operation, not a side effect of deleting the account. A search history is a record of
     * what somebody was curious about, which is frequently the most sensitive thing we hold about them, and
     * being able to erase it without erasing everything else is the point.
     */
    @Modifying
    @Query("DELETE FROM RecentQueryEntity r WHERE r.userId = :userId")
    int clearForUser(@Param("userId") UUID userId);
}
