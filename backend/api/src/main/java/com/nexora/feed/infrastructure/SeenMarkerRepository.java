package com.nexora.feed.infrastructure;

import com.nexora.feed.domain.SeenMarkerEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

/**
 * Impression markers: which posts a viewer has already been shown.
 *
 * @see SeenMarkerEntity for why they deprioritise rather than suppress, and why they expire
 */
public interface SeenMarkerRepository extends JpaRepository<SeenMarkerEntity, SeenMarkerEntity.Key> {

    /**
     * Records a batch of impressions.
     *
     * <h2>{@code ON CONFLICT DO NOTHING}, so a re-report keeps the original {@code seen_at}</h2>
     * Not {@code DO UPDATE}. Refreshing the timestamp would let a client hold a marker alive forever by
     * re-reporting the same post every few days, which quietly converts a seven-day retention into an
     * unbounded one — a privacy property lost to a clause nobody would think to question. It also makes the
     * write idempotent, which matters because impression reporting is a fire-and-forget batch from a client
     * that will retry on a flaky connection.
     *
     * <h2>{@code unnest}, so one statement whatever the batch size</h2>
     * A page is up to a hundred posts and a client may report several pages at once. One prepared statement
     * per batch rather than per post, and no id ever formatted into SQL.
     *
     * @return how many markers were new. The difference between this and the batch size is how many the viewer
     *         had already seen, which is a useful thing for a caller to log and a useless thing to fail on
     */
    @Modifying
    @Query(value = """
            INSERT INTO feed_seen_marker (user_id, post_id, seen_at)
            SELECT :userId, unnest(CAST(:postIds AS uuid[])), :seenAt
            ON CONFLICT (user_id, post_id) DO NOTHING
            """, nativeQuery = true)
    int record(@Param("userId") UUID userId,
               @Param("postIds") UUID[] postIds,
               @Param("seenAt") Instant seenAt);

    /**
     * Which of these posts the viewer has already been shown.
     *
     * <p>Takes the candidate list rather than reading the viewer's whole history, for the same reason
     * {@code PresenceStore.typingIn} does: the history is unbounded and the candidate set is sixty ids. This is
     * an index-only scan on the primary key.
     */
    @Query("""
            SELECT m.postId FROM SeenMarkerEntity m
             WHERE m.userId = :userId
               AND m.postId IN :postIds
            """)
    List<UUID> seenAmong(@Param("userId") UUID userId,
                         @Param("postIds") Collection<UUID> postIds);

    /**
     * Deletes markers older than the retention window.
     *
     * <p>Bounded by {@code limit} and called in a loop by the maintenance worker, rather than one unbounded
     * {@code DELETE}. On a table with a row per impression, an unbounded delete is a long transaction holding
     * locks on the hottest write path in the feed — the classic reaper that takes the product down while
     * tidying up after it.
     *
     * <p>{@code feed_seen_marker_reaper_idx (seen_at)} is what makes the selection cheap.
     */
    @Modifying
    @Query(value = """
            DELETE FROM feed_seen_marker
             WHERE (user_id, post_id) IN (
                 SELECT user_id, post_id FROM feed_seen_marker
                  WHERE seen_at < :cutoff
                  LIMIT :limit
             )
            """, nativeQuery = true)
    int deleteOlderThan(@Param("cutoff") Instant cutoff, @Param("limit") int limit);

    long countByUserId(UUID userId);
}
