package com.nexora.feed.infrastructure;

import com.nexora.feed.domain.TimelineEntryEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface TimelineEntryRepository
        extends JpaRepository<TimelineEntryEntity, TimelineEntryEntity.Key> {

    /**
     * Fans one post out to a batch of followers in a single statement.
     *
     * <p>{@code ON CONFLICT DO NOTHING} is what makes the drain worker's at-least-once delivery safe. A
     * redelivered {@code PostCreated} re-runs this with the same pairs, and without the clause the second run
     * would fail on the primary key, mark the event failed, and retry forever — turning a harmless duplicate
     * into a stuck queue.
     *
     * <p>{@code unnest} rather than a multi-row VALUES list built by string concatenation: one prepared
     * statement whatever the batch size, and no chance of an injection through a formatted id.
     */
    @Modifying
    @Query(value = """
            INSERT INTO feed_timeline_entry
                (user_id, post_id, author_id, post_created_at, source, injected_at)
            SELECT unnest(CAST(:userIds AS uuid[])), :postId, :authorId, :postCreatedAt, :source, now()
            ON CONFLICT (user_id, post_id) DO NOTHING
            """, nativeQuery = true)
    int fanOut(@Param("userIds") UUID[] userIds,
               @Param("postId") UUID postId,
               @Param("authorId") UUID authorId,
               @Param("postCreatedAt") Instant postCreatedAt,
               @Param("source") String source);

    /**
     * A page of one viewer's timeline, newest first.
     *
     * <p>Split from {@link #findChronologicalAfter} rather than using {@code (:before IS NULL OR ...)}, which
     * PostgreSQL rejects with "could not determine data type of parameter" and which cost a 500 on every
     * timeline first page elsewhere in this codebase before it was caught.
     */
    @Query("""
            SELECT e FROM TimelineEntryEntity e
             WHERE e.userId = :userId
             ORDER BY e.postCreatedAt DESC, e.postId DESC
            """)
    List<TimelineEntryEntity> findChronologicalFirstPage(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT e FROM TimelineEntryEntity e
             WHERE e.userId = :userId
               AND e.postCreatedAt < :before
             ORDER BY e.postCreatedAt DESC, e.postId DESC
            """)
    List<TimelineEntryEntity> findChronologicalAfter(@Param("userId") UUID userId,
                                                     @Param("before") Instant before,
                                                     Limit limit);

    default List<TimelineEntryEntity> findChronological(UUID userId, Instant before, Limit limit) {
        return before == null
                ? findChronologicalFirstPage(userId, limit)
                : findChronologicalAfter(userId, before, limit);
    }

    /** Entries by specific authors, for the FOLLOWING and FRIENDS feeds. */
    @Query("""
            SELECT e FROM TimelineEntryEntity e
             WHERE e.userId = :userId
               AND e.authorId IN :authorIds
             ORDER BY e.postCreatedAt DESC, e.postId DESC
            """)
    List<TimelineEntryEntity> findByAuthorsFirstPage(@Param("userId") UUID userId,
                                                     @Param("authorIds") Collection<UUID> authorIds,
                                                     Limit limit);

    @Query("""
            SELECT e FROM TimelineEntryEntity e
             WHERE e.userId = :userId
               AND e.authorId IN :authorIds
               AND e.postCreatedAt < :before
             ORDER BY e.postCreatedAt DESC, e.postId DESC
            """)
    List<TimelineEntryEntity> findByAuthorsAfter(@Param("userId") UUID userId,
                                                 @Param("authorIds") Collection<UUID> authorIds,
                                                 @Param("before") Instant before,
                                                 Limit limit);

    default List<TimelineEntryEntity> findByAuthors(UUID userId, Collection<UUID> authorIds,
                                                    Instant before, Limit limit) {
        if (authorIds.isEmpty()) {
            return List.of();
        }
        return before == null
                ? findByAuthorsFirstPage(userId, authorIds, limit)
                : findByAuthorsAfter(userId, authorIds, before, limit);
    }

    /**
     * Removes every entry authored by one account from one viewer's timeline.
     *
     * <p>The block path. Hydration would have filtered these posts out anyway, so this is not what makes
     * blocking correct — it is what stops a blocked author from consuming a viewer's whole page and leaving it
     * looking empty for no visible reason.
     */
    @Modifying
    @Query("DELETE FROM TimelineEntryEntity e WHERE e.userId = :userId AND e.authorId = :authorId")
    int deleteByViewerAndAuthor(@Param("userId") UUID userId, @Param("authorId") UUID authorId);

    /** Removes a deleted post from every timeline it reached. */
    @Modifying
    @Query("DELETE FROM TimelineEntryEntity e WHERE e.postId = :postId")
    int deleteByPost(@Param("postId") UUID postId);

    long countByUserId(UUID userId);

    /**
     * Prunes one viewer's timeline to the newest {@code keep} entries.
     *
     * <p>An unbounded timeline table is a slow-motion outage: writes stay fast, the index grows, and one day
     * the page query that was always 3 ms is 300 ms with no deploy to blame. Nobody scrolls past a few hundred
     * entries, so anything older is cost without value.
     */
    @Modifying
    @Query(value = """
            DELETE FROM feed_timeline_entry
             WHERE user_id = :userId
               AND post_id NOT IN (
                   SELECT post_id FROM feed_timeline_entry
                    WHERE user_id = :userId
                    ORDER BY post_created_at DESC
                    LIMIT :keep
               )
            """, nativeQuery = true)
    int pruneToNewest(@Param("userId") UUID userId, @Param("keep") int keep);
}
