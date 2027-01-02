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

    /**
     * Bounded scalar membership for the additive ranked HOME continuation. PostgreSQL supplies the
     * exact timestamp and UUID tie ordering; the planner retains this order without re-sorting UUIDs.
     */
    @Query("""
            SELECT new com.nexora.feed.infrastructure.RankedHomeSnapshotRow(e.postId, e.authorId, e.postCreatedAt)
              FROM TimelineEntryEntity e
             WHERE e.userId = :userId
             ORDER BY e.postCreatedAt DESC, e.postId DESC
            """)
    List<RankedHomeSnapshotRow> rankedHomeSnapshot(@Param("userId") UUID userId, Limit limit);

    /** Current rows from the caller's timeline, for ranking and projecting a bounded planned page. */
    @Query("""
            SELECT e FROM TimelineEntryEntity e
             WHERE e.userId = :userId AND e.postId IN :postIds
            """)
    List<TimelineEntryEntity> currentRankedHomeRows(@Param("userId") UUID userId,
                                                    @Param("postIds") Collection<UUID> postIds);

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

    /** Exact PostgreSQL timestamp+UUID tuple, preserving the existing chronological order. */
    @Query(value = """
            SELECT * FROM feed_timeline_entry
             WHERE user_id = :userId
               AND author_id IN (:authorIds)
               AND (post_created_at, post_id) < (:before, :beforeId)
             ORDER BY post_created_at DESC, post_id DESC
             LIMIT :size
            """, nativeQuery = true)
    List<TimelineEntryEntity> findByAuthorsKeysetAfter(@Param("userId") UUID userId,
            @Param("authorIds") Collection<UUID> authorIds, @Param("before") Instant before,
            @Param("beforeId") UUID beforeId, @Param("size") int size);

    /**
     * Removes every entry authored by one account from one viewer's timeline.
     *
     * <p>Hydration would have filtered these posts out anyway, so this is not what makes blocking correct — it
     * is what stops a blocked author from consuming a viewer's whole page and leaving it looking empty for no
     * visible reason.
     *
     * <p>Three callers: {@code FeedService}'s hide-author negative signal, and
     * {@code FeedRelationshipPurgeHandler} for both a block (symmetrically, on both timelines) and an
     * unfollow. This comment previously read "The block path" while no block path called it — the block
     * write published no event, so there was nothing for a consumer to react to. Worth leaving the correction
     * visible: a comment naming a caller that does not exist is indistinguishable from one that does.
     */
    @Modifying
    @Query("DELETE FROM TimelineEntryEntity e WHERE e.userId = :userId AND e.authorId = :authorId")
    int deleteByViewerAndAuthor(@Param("userId") UUID userId, @Param("authorId") UUID authorId);

    /**
     * Removes only the entries that reached one viewer's timeline through a particular relationship.
     *
     * <h2>Why the unscoped delete above is wrong for an unfollow</h2>
     * {@code TimelineEntryEntity.Source} already says this in its own javadoc — "the purge path removes rows by
     * source when a relationship ends" — and the purge path did not. It called
     * {@link #deleteByViewerAndAuthor}, which deletes <b>every</b> row by that author regardless of how it got
     * there.
     *
     * <p>So unfollowing somebody also stripped their posts that had arrived through a community both people are
     * in, or through a page the viewer still follows. Those are memberships the viewer did not touch. The visible
     * result is a community timeline that silently loses one member's posts, with no action that explains it, and
     * it does not come back until that member posts again.
     *
     * <p>A block still uses the unscoped form, and should: a block severs every path between two accounts, so
     * removing rows from every source is the correct behaviour there rather than an over-reach.
     *
     * @param source the relationship that ended. Only rows attributed to it are removed
     */
    @Modifying
    @Query("""
            DELETE FROM TimelineEntryEntity e
             WHERE e.userId = :userId
               AND e.authorId = :authorId
               AND e.source = :source
            """)
    int deleteByViewerAndAuthorAndSource(
            @Param("userId") UUID userId,
            @Param("authorId") UUID authorId,
            @Param("source") com.nexora.feed.domain.TimelineEntryEntity.Source source);

    /** Removes a deleted post from every timeline it reached. */
    @Modifying
    @Query("DELETE FROM TimelineEntryEntity e WHERE e.postId = :postId")
    int deleteByPost(@Param("postId") UUID postId);

    /**
     * The viewers holding one post in their timeline, one keyset page at a time, excluding the author and page
     * fan-out rows. Read by {@code FeedAudiencePurgeHandler} to decide who a narrowed audience no longer admits.
     *
     * <p>{@code feed_timeline_entry_post_idx} leads with {@code post_id}, so this is an index scan however wide the
     * post was fanned out; the {@code user_id} keyset keeps each page bounded.
     */
    @Query("""
            SELECT e.userId FROM TimelineEntryEntity e
             WHERE e.postId = :postId
               AND e.userId <> :authorId
               AND e.userId > :afterUserId
               AND e.source <> com.nexora.feed.domain.TimelineEntryEntity.Source.PAGE
             ORDER BY e.userId
            """)
    List<UUID> findHoldersOfPost(@Param("postId") UUID postId,
                                 @Param("authorId") UUID authorId,
                                 @Param("afterUserId") UUID afterUserId,
                                 Limit limit);

    /** Removes one post from the named viewers' timelines only. */
    @Modifying
    @Query("DELETE FROM TimelineEntryEntity e WHERE e.postId = :postId AND e.userId IN :userIds")
    int deleteByPostForViewers(@Param("postId") UUID postId, @Param("userIds") Collection<UUID> userIds);

    /**
     * Refreshes the cached engagement counts on every copy of one post.
     *
     * <h2>Set, not increment</h2>
     * {@code SET reaction_count = :reactionCount}, taking the authoritative value, rather than
     * {@code = reaction_count + 1}. That is the difference between a cache that self-corrects and one that
     * drifts, and here it is not a preference — {@code reactions} publishes {@code ReactionCreated} and
     * deliberately publishes <b>nothing</b> when a reaction is removed. An increment-driven copy would
     * therefore climb monotonically and never come down, and every un-react would widen the gap permanently.
     * Reading the current count and writing it means each refresh repairs whatever the last one missed, and an
     * at-least-once redelivery is a no-op rather than a double count.
     *
     * <p>Native, and not JPA. This touches one row per viewer who has the post in their timeline — thousands
     * for a popular author. Loading those entities to set an integer on each would be the same work plus a
     * persistence context full of rows nobody reads.
     *
     * <p>{@code feed_timeline_entry_post_idx} exists for this statement. Every other index on the table leads
     * with {@code user_id} or {@code author_id}, so without it this is a sequential scan of the largest table
     * in the schema on every reaction.
     *
     * @return how many timeline copies were updated. Zero is normal and not an error: the post may be by an
     *         author above the fan-out threshold, in which case only their own row exists
     */
    @Modifying
    @Query(value = """
            UPDATE feed_timeline_entry
               SET reaction_count = :reactionCount,
                   comment_count  = :commentCount
             WHERE post_id = :postId
               AND (reaction_count <> :reactionCount OR comment_count <> :commentCount)
            """, nativeQuery = true)
    int refreshEngagement(@Param("postId") UUID postId,
                          @Param("reactionCount") int reactionCount,
                          @Param("commentCount") int commentCount);

    long countByUserId(UUID userId);

    /**
     * Viewers whose timeline is over the cap, so the reaper has something bounded to work on.
     *
     * <p>A {@code GROUP BY … HAVING} over the whole table, which sounds alarming and is the cheapest honest
     * option. The alternatives were a running count per user — a second table to keep in step with a fan-out
     * that writes in bulk, and therefore a new way to be wrong — or pruning every user on every pass, which is
     * an unbounded amount of work to discover that nobody needs pruning.
     *
     * <p>The index {@code feed_timeline_entry_chronological_idx} leads with {@code user_id}, so this is an
     * index-only scan rather than a heap scan, and {@code LIMIT} keeps one pass bounded regardless of how far
     * behind the reaper has fallen.
     */
    @Query(value = """
            SELECT user_id FROM feed_timeline_entry
             GROUP BY user_id
            HAVING count(*) > :keep
             LIMIT :limit
            """, nativeQuery = true)
    List<UUID> findUsersOverCap(@Param("keep") int keep, @Param("limit") int limit);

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
