package com.nexora.socialgraph.infrastructure;

import com.nexora.socialgraph.domain.FriendshipEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface FriendshipRepository extends JpaRepository<FriendshipEntity, UUID> {

    /**
     * Whether two accounts are friends.
     *
     * <p>Takes the pair in canonical order — {@code FriendshipEntity.canonicalLow/High} — because the row
     * only exists under that ordering. Passing them the wrong way round would return "not friends" for a
     * real friendship, so the ordering is the caller's responsibility and the helpers exist to make it
     * hard to get wrong.
     */
    @Query("""
            SELECT COUNT(f) > 0 FROM FriendshipEntity f
             WHERE f.userAId = :low AND f.userBId = :high
            """)
    boolean existsCanonical(@Param("low") UUID low, @Param("high") UUID high);

    /**
     * Which of {@code others} are friends with {@code userId}.
     *
     * <p>Checks both columns in one query rather than canonicalising every candidate in Java, and returns
     * the <em>other</em> party's id so the caller gets a set it can test directly.
     */
    @Query("""
            SELECT CASE WHEN f.userAId = :userId THEN f.userBId ELSE f.userAId END
              FROM FriendshipEntity f
             WHERE (f.userAId = :userId AND f.userBId IN :others)
                OR (f.userBId = :userId AND f.userAId IN :others)
            """)
    List<UUID> findFriendIdsAmong(@Param("userId") UUID userId,
                                  @Param("others") Collection<UUID> others);

    /** Every friend of an account, as ids. Used for the mutual-friend intersection. */
    @Query("""
            SELECT CASE WHEN f.userAId = :userId THEN f.userBId ELSE f.userAId END
              FROM FriendshipEntity f
             WHERE f.userAId = :userId OR f.userBId = :userId
            """)
    List<UUID> findFriendIds(@Param("userId") UUID userId, Limit limit);

    /**
     * Mutual friend count, computed in the database.
     *
     * <p>Two id lists intersected in SQL rather than in Java: on an account with thousands of friends,
     * shipping both lists to the application to intersect them is a lot of rows moved to produce one
     * integer. Capped by the caller, because the honest product answer is "12 mutual friends" and an
     * uncapped count is a slow query on a read path.
     */
    @Query(value = """
            SELECT COUNT(*) FROM (
                SELECT CASE WHEN user_a_id = :viewerId THEN user_b_id ELSE user_a_id END AS friend_id
                  FROM socialgraph_friendship
                 WHERE user_a_id = :viewerId OR user_b_id = :viewerId
                INTERSECT
                SELECT CASE WHEN user_a_id = :targetId THEN user_b_id ELSE user_a_id END AS friend_id
                  FROM socialgraph_friendship
                 WHERE user_a_id = :targetId OR user_b_id = :targetId
            ) shared
            """, nativeQuery = true)
    long countMutualFriends(@Param("viewerId") UUID viewerId, @Param("targetId") UUID targetId);

    @Query("""
            SELECT f FROM FriendshipEntity f
             WHERE f.userAId = :userId OR f.userBId = :userId
             ORDER BY f.createdAt DESC
            """)
    List<FriendshipEntity> findByUser(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT COUNT(f) FROM FriendshipEntity f
             WHERE f.userAId = :userId OR f.userBId = :userId
            """)
    long countByUser(@Param("userId") UUID userId);

    @Modifying
    @Query("DELETE FROM FriendshipEntity f WHERE f.userAId = :low AND f.userBId = :high")
    int deleteCanonical(@Param("low") UUID low, @Param("high") UUID high);
}
