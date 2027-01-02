package com.nexora.socialgraph.infrastructure;

import com.nexora.socialgraph.domain.FollowEntity;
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
public interface FollowRepository extends JpaRepository<FollowEntity, UUID> {

    Optional<FollowEntity> findByFollowerIdAndFolloweeId(UUID followerId, UUID followeeId);

    /**
     * One edge, row-locked for the rest of the transaction.
     *
     * <p>For the paths that destroy an edge and decrement its counters. Without the lock, an unfollow and a block
     * of the same pair could both read the edge, one delete it, and both decrement — the counter would drift by
     * one per race. With it the second reader waits, then re-reads under READ COMMITTED and finds nothing to
     * count.
     */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT f FROM FollowEntity f WHERE f.followerId = :followerId AND f.followeeId = :followeeId")
    Optional<FollowEntity> findEdgeForUpdate(@Param("followerId") UUID followerId,
                                             @Param("followeeId") UUID followeeId);

    /**
     * Moves a pending edge to {@code ACTIVE}, only if it is still pending.
     *
     * <p>A conditional update rather than a dirty entity, so two concurrent approvals of the same request cannot
     * both count as a new follower: exactly one of them matches the row. Native, so the managed entity the caller
     * loaded is stale afterwards and must not be read for its state.
     *
     * @return 1 when this call activated the edge, 0 when it was no longer pending
     */
    @Modifying
    @Query(value = """
            UPDATE socialgraph_follow SET state = 'ACTIVE'
             WHERE id = :id AND followee_id = :followeeId AND state = 'PENDING'
            """, nativeQuery = true)
    int activatePending(@Param("id") UUID id, @Param("followeeId") UUID followeeId);

    /**
     * Which of {@code followeeIds} the viewer actively follows.
     *
     * <p>Returns ids rather than entities: this runs on every list render and the rows are never used
     * for anything but a set-membership test, so materialising entities would be wasted work and wasted
     * heap. {@code state = 'ACTIVE'} is in the query, not the caller — a pending follow grants nothing,
     * and a caller that forgot to filter would silently make a private account public.
     */
    @Query("""
            SELECT f.followeeId FROM FollowEntity f
             WHERE f.followerId = :followerId
               AND f.followeeId IN :followeeIds
               AND f.state = 'ACTIVE'
            """)
    List<UUID> findActiveFolloweeIdsIn(@Param("followerId") UUID followerId,
                                       @Param("followeeIds") Collection<UUID> followeeIds);

    /** Pending outgoing targets only; these ids must never be used as an access grant. */
    @Query("""
            SELECT f.followeeId FROM FollowEntity f
             WHERE f.followerId = :followerId AND f.followeeId IN :followeeIds AND f.state = 'PENDING'
            """)
    List<UUID> findPendingFolloweeIdsIn(@Param("followerId") UUID followerId,
                                        @Param("followeeIds") Collection<UUID> followeeIds);

    /** The reverse direction, for the same batch. */
    @Query("""
            SELECT f.followerId FROM FollowEntity f
             WHERE f.followeeId = :followeeId
               AND f.followerId IN :followerIds
               AND f.state = 'ACTIVE'
            """)
    List<UUID> findActiveFollowerIdsIn(@Param("followeeId") UUID followeeId,
                                       @Param("followerIds") Collection<UUID> followerIds);

    /**
     * An account's followers, newest edge first, first page.
     *
     * <h2>Keyset on {@code (created_at, follower_id)}</h2>
     * The other side's id is the tiebreak, not the edge id, because it is unique per followee (the pair index) and
     * it is already in the response — so the client's cursor is {@code (since, userId)} of the last row and no edge
     * id has to be exposed. Served by {@code socialgraph_follow_followers_keyset_idx} (V1038), whose column order
     * and directions match the {@code ORDER BY} exactly, so a page is an index range scan with no sort.
     *
     * <p>Native because the row-value comparison in the next-page form is what lets the whole keyset be one index
     * condition; the JPQL {@code (a < x OR (a = x AND b < y))} spelling is correct and leaves the planner filtering
     * instead of seeking.
     */
    @Query(value = """
            SELECT * FROM socialgraph_follow f
             WHERE f.followee_id = :followeeId AND f.state = 'ACTIVE'
             ORDER BY f.created_at DESC, f.follower_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FollowEntity> findFollowersFirstPage(@Param("followeeId") UUID followeeId, @Param("max") int max);

    /**
     * The next page of followers, strictly after {@code (before, beforeId)} in the order above.
     *
     * <p>Split from the first page for the untyped-null reason on {@link #findPendingFollowersFirstPage}.
     */
    @Query(value = """
            SELECT * FROM socialgraph_follow f
             WHERE f.followee_id = :followeeId AND f.state = 'ACTIVE'
               AND (f.created_at, f.follower_id) < (:before, :beforeId)
             ORDER BY f.created_at DESC, f.follower_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FollowEntity> findFollowersBefore(@Param("followeeId") UUID followeeId,
                                           @Param("before") Instant before,
                                           @Param("beforeId") UUID beforeId,
                                           @Param("max") int max);

    /** The accounts an account follows, newest edge first, first page. Mirror of the followers pair. */
    @Query(value = """
            SELECT * FROM socialgraph_follow f
             WHERE f.follower_id = :followerId AND f.state = 'ACTIVE'
             ORDER BY f.created_at DESC, f.followee_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FollowEntity> findFollowingFirstPage(@Param("followerId") UUID followerId, @Param("max") int max);

    @Query(value = """
            SELECT * FROM socialgraph_follow f
             WHERE f.follower_id = :followerId AND f.state = 'ACTIVE'
               AND (f.created_at, f.followee_id) < (:before, :beforeId)
             ORDER BY f.created_at DESC, f.followee_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FollowEntity> findFollowingBefore(@Param("followerId") UUID followerId,
                                           @Param("before") Instant before,
                                           @Param("beforeId") UUID beforeId,
                                           @Param("max") int max);

    /**
     * Followers, dispatching on the cursor.
     *
     * @param before   the last row's {@code since}, or null for the first page
     * @param beforeId the last row's {@code userId}; null means "every edge at {@code before} was already served",
     *                 which is what a client that only sends a timestamp is asking for — see
     *                 {@link GraphKeyset#LOWEST_ID}
     */
    default List<FollowEntity> findFollowers(UUID followeeId, Instant before, UUID beforeId, int max) {
        return before == null
                ? findFollowersFirstPage(followeeId, max)
                : findFollowersBefore(followeeId, before, GraphKeyset.idOrLowest(beforeId), max);
    }

    /** Following, dispatching on the cursor. Same contract as {@link #findFollowers}. */
    default List<FollowEntity> findFollowing(UUID followerId, Instant before, UUID beforeId, int max) {
        return before == null
                ? findFollowingFirstPage(followerId, max)
                : findFollowingBefore(followerId, before, GraphKeyset.idOrLowest(beforeId), max);
    }

    /**
     * Follow requests awaiting this account's approval, newest first.
     *
     * <p>Split from {@link #findPendingFollowersAfter} rather than written with
     * {@code (:after IS NULL OR ...)}, which PostgreSQL rejects for a parameter it can only see inside an
     * {@code IS NULL} test.
     */
    @Query("""
            SELECT f FROM FollowEntity f
             WHERE f.followeeId = :followeeId AND f.state = 'PENDING'
             ORDER BY f.createdAt DESC
            """)
    List<FollowEntity> findPendingFollowersFirstPage(@Param("followeeId") UUID followeeId, Limit limit);

    @Query("""
            SELECT f FROM FollowEntity f
             WHERE f.followeeId = :followeeId AND f.state = 'PENDING'
               AND f.createdAt < :after
             ORDER BY f.createdAt DESC
            """)
    List<FollowEntity> findPendingFollowersAfter(@Param("followeeId") UUID followeeId,
                                                 @Param("after") Instant after,
                                                 Limit limit);

    default List<FollowEntity> findPendingFollowers(UUID followeeId, Instant after, Limit limit) {
        return after == null
                ? findPendingFollowersFirstPage(followeeId, limit)
                : findPendingFollowersAfter(followeeId, after, limit);
    }

    /** Stable own pending follow queue; keep the literal state for the existing partial index. */
    @Query(value = """
            SELECT * FROM socialgraph_follow
             WHERE followee_id = :userId AND state = 'PENDING'
             ORDER BY created_at DESC, id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FollowEntity> findPendingKeysetFirst(@Param("userId") UUID userId,
                                             @Param("max") int max);

    @Query(value = """
            SELECT * FROM socialgraph_follow
             WHERE followee_id = :userId AND state = 'PENDING'
               AND (created_at, id) < (:after, :afterId)
             ORDER BY created_at DESC, id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FollowEntity> findPendingKeysetAfter(@Param("userId") UUID userId,
                                             @Param("after") Instant after,
                                             @Param("afterId") UUID afterId,
                                             @Param("max") int max);

    /**
     * One pending edge, addressed to this account.
     *
     * <p>Scoped by {@code followeeId} in the query rather than checked after loading, so a caller cannot
     * approve an edge pointing at somebody else even if it knows the id.
     */
    @Query("""
            SELECT f FROM FollowEntity f
             WHERE f.id = :id AND f.followeeId = :followeeId AND f.state = 'PENDING'
            """)
    Optional<FollowEntity> findPendingFor(@Param("id") UUID id,
                                          @Param("followeeId") UUID followeeId);

    @Query("SELECT COUNT(f) FROM FollowEntity f WHERE f.followeeId = :userId AND f.state = 'PENDING'")
    long countPendingFollowers(@Param("userId") UUID userId);

    @Query("SELECT COUNT(f) FROM FollowEntity f WHERE f.followeeId = :userId AND f.state = 'ACTIVE'")
    long countFollowers(@Param("userId") UUID userId);

    @Query("SELECT COUNT(f) FROM FollowEntity f WHERE f.followerId = :userId AND f.state = 'ACTIVE'")
    long countFollowing(@Param("userId") UUID userId);

    /**
     * Active follower ids for fan-out, keyset-paged by follower id.
     *
     * <p>Paged on {@code followerId} rather than {@code createdAt} because ties matter here: a burst of
     * follows sharing a timestamp would make a timestamp cursor skip or repeat rows, and a fan-out that
     * skips rows drops a post out of somebody's feed with no error anywhere.
     */
    @Query("""
            SELECT f.followerId FROM FollowEntity f
             WHERE f.followeeId = :userId AND f.state = 'ACTIVE'
             ORDER BY f.followerId ASC
            """)
    List<UUID> findActiveFollowerIdsFirstPage(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT f.followerId FROM FollowEntity f
             WHERE f.followeeId = :userId AND f.state = 'ACTIVE'
               AND f.followerId > :after
             ORDER BY f.followerId ASC
            """)
    List<UUID> findActiveFollowerIdsAfter(@Param("userId") UUID userId,
                                          @Param("after") UUID after,
                                          Limit limit);

    default List<UUID> findActiveFollowerIds(UUID userId, UUID after, Limit limit) {
        return after == null
                ? findActiveFollowerIdsFirstPage(userId, limit)
                : findActiveFollowerIdsAfter(userId, after, limit);
    }

    /**
     * Followees ordered by their follower count, largest first.
     *
     * <p>A left join, not an inner one: {@code socialgraph_counter} has a row per account only once
     * something has updated it, and an inner join would silently drop every followee whose counter row does
     * not exist yet — which for a young account is all of them. {@code COALESCE} treats a missing counter as
     * zero reach, which puts it last rather than nowhere.
     */
    @Query(value = """
            SELECT f.followee_id
              FROM socialgraph_follow f
              LEFT JOIN socialgraph_counter c ON c.user_id = f.followee_id
             WHERE f.follower_id = :userId AND f.state = 'ACTIVE'
             ORDER BY COALESCE(c.follower_count, 0) DESC, f.followee_id ASC
             LIMIT :max
            """, nativeQuery = true)
    List<UUID> findActiveFolloweeIdsByReach(@Param("userId") UUID userId, @Param("max") int max);

    /** Follower counts for a set of authors, for the fan-out threshold decision. */
    @Query(value = """
            SELECT f.followee_id, COUNT(*) AS follower_count
              FROM socialgraph_follow f
             WHERE f.followee_id IN (:authorIds) AND f.state = 'ACTIVE'
             GROUP BY f.followee_id
            """, nativeQuery = true)
    List<Object[]> countActiveFollowersFor(@Param("authorIds") Collection<UUID> authorIds);

    /**
     * Removes both follow edges between a pair.
     *
     * <p>Called when a block is created. Leaving the edges would mean the blocked account still counted
     * as a follower, still satisfied a {@code FOLLOWERS} audience the instant the block were lifted, and
     * still showed up in the follower list.
     */
    @Modifying
    @Query("""
            DELETE FROM FollowEntity f
             WHERE (f.followerId = :one AND f.followeeId = :other)
                OR (f.followerId = :other AND f.followeeId = :one)
            """)
    int deleteBothDirections(@Param("one") UUID one, @Param("other") UUID other);

    /**
     * Follow-then-unfollow cycles against one target, and when the last one was.
     *
     * <p>The follow-farming signal: follow to trigger a follow-back notification, then quietly reclaim
     * the follow slot ({@code THREAT_MODEL.md} T-18). Counted from a dedicated churn row rather than from
     * live edges, because the live edge is exactly what the pattern removes.
     *
     * <p>Returns a typed projection rather than {@code Object[]}. The array form looked simpler and was a
     * trap: for a native query with no matching row, Spring Data hands back a <em>present</em>
     * {@code Optional} wrapping a zero-length array, so {@code row[0]} throws
     * {@code ArrayIndexOutOfBoundsException} on the completely normal "this pair has no history" path. A
     * projection cannot express that state at all.
     */
    @Query(value = """
            SELECT cycle_count AS cycleCount, last_at AS lastAt
              FROM socialgraph_follow_churn
             WHERE follower_id = :followerId
               AND followee_id = :followeeId
            """, nativeQuery = true)
    List<ChurnRow> findChurn(@Param("followerId") UUID followerId,
                             @Param("followeeId") UUID followeeId);

    /** Projection for {@link #findChurn}. Aliases in the query must match these accessors. */
    interface ChurnRow {
        int getCycleCount();

        Instant getLastAt();
    }

    /**
     * Records one follow-then-unfollow cycle.
     *
     * <p>An upsert rather than a read-modify-write, so two concurrent unfollows cannot both read
     * {@code cycle_count = 1} and both write 2. The window reset is part of the same statement: a pair
     * that has been quiet for longer than the window starts again from one rather than carrying a grudge
     * forever.
     */
    @Modifying
    @Query(value = """
            INSERT INTO socialgraph_follow_churn (follower_id, followee_id, cycle_count, first_at, last_at)
            VALUES (:followerId, :followeeId, 1, :now, :now)
            ON CONFLICT (follower_id, followee_id) DO UPDATE
               SET cycle_count = CASE
                       WHEN socialgraph_follow_churn.last_at < :windowStart THEN 1
                       ELSE socialgraph_follow_churn.cycle_count + 1
                   END,
                   first_at = CASE
                       WHEN socialgraph_follow_churn.last_at < :windowStart THEN :now
                       ELSE socialgraph_follow_churn.first_at
                   END,
                   last_at = :now
            """, nativeQuery = true)
    int recordChurnCycle(@Param("followerId") UUID followerId,
                         @Param("followeeId") UUID followeeId,
                         @Param("now") Instant now,
                         @Param("windowStart") Instant windowStart);
}
