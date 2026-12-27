package com.nexora.shortvideo.infrastructure;

import com.nexora.shortvideo.domain.ShortVideoEntity;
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

/**
 * Short videos, by author and by recency.
 *
 * <p>Same no-nullable-predicate rule as the rest of the codebase: first-page and after-page are separate
 * statements with a {@code default} dispatcher, so each can use its partial index and an untyped null never
 * reaches PostgreSQL.
 */
@Repository
public interface ShortVideoRepository extends JpaRepository<ShortVideoEntity, UUID> {

    @Query("SELECT v FROM ShortVideoEntity v WHERE v.id = :id")
    Optional<ShortVideoEntity> findAnyById(@Param("id") UUID id);

    @Query("SELECT v FROM ShortVideoEntity v WHERE v.postId = :postId AND v.deletedAt IS NULL")
    Optional<ShortVideoEntity> findByPost(@Param("postId") UUID postId);

    /** Lock the exact current live companion association; two results mean an ambiguous legacy pair. */
    @Query(value = """
            SELECT id FROM shortvideo_item
             WHERE author_id = :authorId AND post_id = :postId AND deleted_at IS NULL
             ORDER BY id LIMIT 2 FOR NO KEY UPDATE
            """, nativeQuery = true)
    List<UUID> lockCompanionMirror(@Param("postId") UUID postId, @Param("authorId") UUID authorId);

    /** Change only the candidate mirror; never overwrite watch counters or deletion state. */
    @Modifying
    @Query(value = """
            UPDATE shortvideo_item SET audience = :audience
             WHERE id = :id AND post_id = :postId AND author_id = :authorId AND deleted_at IS NULL
               AND audience <> :audience
            """, nativeQuery = true)
    int refreshCompanionMirror(@Param("id") UUID id, @Param("postId") UUID postId,
                               @Param("authorId") UUID authorId, @Param("audience") String audience);

    @Query("SELECT v FROM ShortVideoEntity v WHERE v.id IN :ids AND v.deletedAt IS NULL")
    List<ShortVideoEntity> findAllLive(@Param("ids") Collection<UUID> ids);

    // ------------------------------------------------------------------ the immersive feed
    //
    // Ordered newest-first over `shortvideo_item_public_recent_idx`, which is partial on
    // (deleted_at IS NULL AND audience = 'PUBLIC'). The index is what makes this a bounded index scan rather
    // than a filter over the whole catalogue, and it is the reason the feed's candidate set is PUBLIC-only:
    // a mixed-audience scan would have to read and discard rows the viewer cannot see, so the cost of a page
    // would depend on how much private content other people had posted.

    @Query("""
            SELECT v FROM ShortVideoEntity v
             WHERE v.deletedAt IS NULL AND v.audience = 'PUBLIC'
             ORDER BY v.createdAt DESC, v.id DESC
            """)
    List<ShortVideoEntity> findPublicFirstPage(Limit limit);

    @Query("""
            SELECT v FROM ShortVideoEntity v
             WHERE v.deletedAt IS NULL AND v.audience = 'PUBLIC'
               AND (v.createdAt < :before OR (v.createdAt = :before AND v.id < :beforeId))
             ORDER BY v.createdAt DESC, v.id DESC
            """)
    List<ShortVideoEntity> findPublicAfter(@Param("before") Instant before,
                                           @Param("beforeId") UUID beforeId,
                                           Limit limit);

    default List<ShortVideoEntity> findPublic(Instant before, UUID beforeId, Limit limit) {
        return before == null || beforeId == null
                ? findPublicFirstPage(limit)
                : findPublicAfter(before, beforeId, limit);
    }

    /**
     * Public videos since an instant, for the recommendation candidate set.
     *
     * <p>A window rather than a page: a candidate generator wants "what is new", not "the next page of
     * everything". Bounded, and ordered by view count so a capped set keeps the ones with some signal — a
     * recency-ordered cap would fill entirely with videos posted in the last minute, most of which nobody has
     * watched.
     */
    @Query("""
            SELECT v FROM ShortVideoEntity v
             WHERE v.deletedAt IS NULL AND v.audience = 'PUBLIC' AND v.createdAt >= :since
             ORDER BY v.viewCount DESC, v.createdAt DESC
            """)
    List<ShortVideoEntity> findPublicSince(@Param("since") Instant since, Limit limit);

    // ------------------------------------------------------------------ one author

    @Query("""
            SELECT v FROM ShortVideoEntity v
             WHERE v.authorId = :authorId AND v.deletedAt IS NULL
             ORDER BY v.createdAt DESC, v.id DESC
            """)
    List<ShortVideoEntity> findByAuthorFirstPage(@Param("authorId") UUID authorId, Limit limit);

    @Query("""
            SELECT v FROM ShortVideoEntity v
             WHERE v.authorId = :authorId AND v.deletedAt IS NULL
               AND (v.createdAt < :before OR (v.createdAt = :before AND v.id < :beforeId))
             ORDER BY v.createdAt DESC, v.id DESC
            """)
    List<ShortVideoEntity> findByAuthorAfter(@Param("authorId") UUID authorId,
                                             @Param("before") Instant before,
                                             @Param("beforeId") UUID beforeId,
                                             Limit limit);

    default List<ShortVideoEntity> findByAuthor(UUID authorId, Instant before, UUID beforeId,
                                                Limit limit) {
        return before == null || beforeId == null
                ? findByAuthorFirstPage(authorId, limit)
                : findByAuthorAfter(authorId, before, beforeId, limit);
    }

    /** Serialize the existing publication cap per author, including an empty set of videos. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:shortvideo:publish-author:v1:', CAST(:authorId AS text)), 0))
            """, nativeQuery = true)
    Integer lockPublicationAuthor(@Param("authorId") UUID authorId);

    @Query("SELECT COUNT(v) FROM ShortVideoEntity v "
            + "WHERE v.authorId = :authorId AND v.deletedAt IS NULL AND v.createdAt >= :since")
    long countByAuthorSince(@Param("authorId") UUID authorId, @Param("since") Instant since);

    /** Current committed count before this transaction advances it, under the live item's row lock. */
    @Query(value = """
            SELECT view_count FROM shortvideo_item WHERE id = :itemId AND deleted_at IS NULL FOR NO KEY UPDATE
            """, nativeQuery = true)
    Optional<Long> lockLiveViewCount(@Param("itemId") UUID itemId);

    /** Only the author's exact still-live row is retired; don't write stale counters or audience back. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE shortvideo_item SET deleted_at = :now
             WHERE id = :itemId AND author_id = :authorId AND deleted_at IS NULL
            """, nativeQuery = true)
    int markDeletedByOwner(@Param("itemId") UUID itemId, @Param("authorId") UUID authorId,
                           @Param("now") Instant now);

    /**
     * Advances the three denormalised counters in one statement.
     *
     * <p>Targeted increments rather than read-modify-write, so two viewers starting the same video in the same
     * millisecond cannot both read {@code n} and both write {@code n+1}. Native because JPQL cannot express a
     * conditional increment and three separate statements would triple the write cost of the highest-frequency
     * event in the product.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE shortvideo_item
               SET view_count       = view_count + :starts,
                   completion_count = completion_count + :completions,
                   replay_count     = replay_count + :replays
             WHERE id = :itemId
            """, nativeQuery = true)
    void advanceCounters(@Param("itemId") UUID itemId,
                         @Param("starts") long starts,
                         @Param("completions") long completions,
                         @Param("replays") long replays);

    /** Author totals over a window, for a creator dashboard. */
    @Query("""
            SELECT COUNT(v), COALESCE(SUM(v.viewCount), 0), COALESCE(SUM(v.completionCount), 0),
                   COALESCE(SUM(v.replayCount), 0)
              FROM ShortVideoEntity v
             WHERE v.authorId = :authorId AND v.deletedAt IS NULL AND v.createdAt >= :since
            """)
    List<Object[]> totalsForAuthor(@Param("authorId") UUID authorId, @Param("since") Instant since);
}
