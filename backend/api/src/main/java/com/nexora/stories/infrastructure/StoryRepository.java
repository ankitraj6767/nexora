package com.nexora.stories.infrastructure;

import com.nexora.stories.domain.StoryEntity;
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
 * Stories, by author and by expiry.
 *
 * <h2>No {@code (:x IS NULL OR …)} queries</h2>
 * Same rule as {@code CommunityRepository}: an untyped null in a PostgreSQL comparison is a runtime error, so
 * the first-page and after-page forms are separate methods with a {@code default} dispatcher. It also keeps
 * each statement's plan honest — the nullable form cannot use the partial index.
 */
@Repository
public interface StoryRepository extends JpaRepository<StoryEntity, UUID> {

    /** By id, including expired and deleted. The gate decides; this does not pre-filter. */
    @Query("SELECT s FROM StoryEntity s WHERE s.id = :id")
    Optional<StoryEntity> findAnyById(@Param("id") UUID id);

    /**
     * One author's live stories, oldest first.
     *
     * <p>Oldest first because a story set is watched as a sequence in the order it was posted — a viewer
     * opening somebody's story expects the beginning of the day, not the end of it. Every other list in the
     * product is newest-first, so this is the exception and it is deliberate.
     */
    @Query("""
            SELECT s FROM StoryEntity s
             WHERE s.authorId = :authorId AND s.deletedAt IS NULL AND s.expiresAt > :now
             ORDER BY s.createdAt ASC, s.id ASC
            """)
    List<StoryEntity> findLiveByAuthor(@Param("authorId") UUID authorId,
                                       @Param("now") Instant now,
                                       Limit limit);

    /**
     * Live stories across a set of authors, for the tray.
     *
     * <p>One query for the whole tray. Asking per author would be one query per row, which for a viewer
     * following 500 accounts is how a home screen becomes a database incident — and the tray is the first
     * thing rendered on it.
     */
    @Query("""
            SELECT s FROM StoryEntity s
             WHERE s.authorId IN :authorIds AND s.deletedAt IS NULL AND s.expiresAt > :now
             ORDER BY s.createdAt DESC, s.id DESC
            """)
    List<StoryEntity> findLiveByAuthors(@Param("authorIds") Collection<UUID> authorIds,
                                        @Param("now") Instant now,
                                        Limit limit);

    /**
     * The author's own archive: expired but not yet archived, plus archived.
     *
     * <p>Includes archived rows, because the archive is the point of the surface. Excludes deleted ones: an
     * author who deleted a story asked for it to be gone, and an archive that resurrects deletions is a
     * feature that undoes an explicit instruction.
     */
    @Query("""
            SELECT s FROM StoryEntity s
             WHERE s.authorId = :authorId AND s.deletedAt IS NULL
             ORDER BY s.createdAt DESC, s.id DESC
            """)
    List<StoryEntity> findArchiveFirstPage(@Param("authorId") UUID authorId, Limit limit);

    @Query("""
            SELECT s FROM StoryEntity s
             WHERE s.authorId = :authorId AND s.deletedAt IS NULL
               AND (s.createdAt < :before OR (s.createdAt = :before AND s.id < :beforeId))
             ORDER BY s.createdAt DESC, s.id DESC
            """)
    List<StoryEntity> findArchiveAfter(@Param("authorId") UUID authorId,
                                       @Param("before") Instant before,
                                       @Param("beforeId") UUID beforeId,
                                       Limit limit);

    /** Dispatches on the cursor. {@code createdAt} is a uuid7-ordered timestamp, so the id is the tiebreak. */
    default List<StoryEntity> findArchive(UUID authorId, Instant before, UUID beforeId, Limit limit) {
        return before == null || beforeId == null
                ? findArchiveFirstPage(authorId, limit)
                : findArchiveAfter(authorId, before, beforeId, limit);
    }

    /**
     * Expired stories past their author-only window, for archiving.
     *
     * <p>Bounded by {@code limit} and ordered so the worker makes forward progress: each pass archives the
     * oldest batch, so a backlog drains rather than the same rows being re-read.
     */
    @Query("""
            SELECT s.id AS id, s.authorId AS authorId FROM StoryEntity s
             WHERE s.deletedAt IS NULL AND s.archivedAt IS NULL AND s.expiresAt < :threshold
             ORDER BY s.expiresAt ASC, s.id ASC
            """)
    List<ArchiveCandidate> findArchivable(@Param("threshold") Instant threshold, Limit limit);

    /** Only immutable candidate identity crosses the owner-lock boundary. */
    interface ArchiveCandidate {
        UUID getId();
        UUID getAuthorId();
    }

    /** Archive only this still-due row; never write back a stale entity snapshot. */
    @Modifying(flushAutomatically = true)
    @Query("""
            UPDATE StoryEntity s SET s.archivedAt = :now
             WHERE s.id = :id AND s.authorId = :authorId
               AND s.deletedAt IS NULL AND s.archivedAt IS NULL AND s.expiresAt < :threshold
            """)
    int archiveIfDue(@Param("id") UUID id, @Param("authorId") UUID authorId,
                     @Param("threshold") Instant threshold, @Param("now") Instant now);

    /** Serialize owner highlight mutations, deletion and archival with the same transaction lock. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:stories:highlight-owner:v1:', CAST(:ownerId AS text)), 0))
            """, nativeQuery = true)
    Integer lockLifecycleOwner(@Param("ownerId") UUID ownerId);

    /**
     * Live stories that have just expired, for the removal event.
     *
     * <p>Separate from {@link #findArchivable} because the two happen at different times: expiry is
     * immediate and archiving is seven days later. Folding them together would delay the
     * {@code StoryRemoved} event by a week, so a consumer purging a tray cache would serve expired stories
     * for that whole period.
     */
    @Query("""
            SELECT s.id FROM StoryEntity s
             WHERE s.deletedAt IS NULL AND s.expiresAt <= :now AND s.expiresAt > :since
             ORDER BY s.expiresAt ASC
            """)
    List<UUID> findNewlyExpired(@Param("since") Instant since, @Param("now") Instant now, Limit limit);

    /** Serialize the existing live-story creation cap for one author, including an empty story set. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:stories:create-author:v1:', CAST(:authorId AS text)), 0))
            """, nativeQuery = true)
    Integer lockCreationAuthor(@Param("authorId") UUID authorId);

    @Query("SELECT COUNT(s) FROM StoryEntity s "
            + "WHERE s.authorId = :authorId AND s.deletedAt IS NULL AND s.expiresAt > :now")
    long countLiveByAuthor(@Param("authorId") UUID authorId, @Param("now") Instant now);

    /**
     * Recount in a fresh statement after acquiring the story row lock. Waiting inside the same UPDATE can
     * otherwise retain a pre-commit aggregate snapshot from a concurrent legitimate view or eviction.
     * The lock mode is compatible with the foreign-key key-share locks on view rows.
     */
    default void recountViews(UUID storyId) {
        if (lockViewRecount(storyId).isPresent()) {
            recountLockedViews(storyId);
        }
    }

    @Query(value = "SELECT id FROM stories_story WHERE id = :storyId FOR NO KEY UPDATE", nativeQuery = true)
    Optional<UUID> lockViewRecount(@Param("storyId") UUID storyId);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE stories_story
               SET view_count = (SELECT COUNT(*) FROM stories_view v WHERE v.story_id = :storyId)
             WHERE id = :storyId
            """, nativeQuery = true)
    void recountLockedViews(@Param("storyId") UUID storyId);

    /**
     * Applies a delta to the denormalised reaction count.
     *
     * <h2>An increment, and not a recount</h2>
     * The opposite choice from {@link #recountViews(UUID)} directly above, which is worth explaining because the two
     * sit next to each other and look like they should match.
     *
     * <p>{@code recountViews} can read its own source: {@code stories_view} is a table this module owns. The
     * reaction source is {@code reactions_reaction}, which belongs to another module — so a recount here would
     * mean {@code stories} issuing a subquery against a table across a module boundary, which is exactly the
     * coupling {@code ReactableTarget} exists to avoid. {@code reactions} calls this with a delta because a
     * delta is all it can honestly hand over through the port.
     *
     * <p>{@code GREATEST(0, ...)} guards the floor. {@code stories_story_reaction_count_non_negative} would
     * otherwise turn an accounting mistake into a failed un-react — the user taps to remove their reaction, the
     * statement violates the constraint, and the whole transaction rolls back, so they cannot un-react at all
     * until somebody repairs the row. Clamping keeps the control usable and leaves the discrepancy visible to
     * {@code ReactionCounterReconciliationWorker}, which reports drift rather than hiding it.
     *
     * <p>Native, and no {@code clearAutomatically}: this runs inside {@code ReactionService.react}'s
     * transaction, and the entity is not re-read afterwards in that path.
     */
    @Modifying
    @Query(value = """
            UPDATE stories_story
               SET reaction_count = GREATEST(0, reaction_count + :delta)
             WHERE id = :storyId
            """, nativeQuery = true)
    int adjustReactionCount(@Param("storyId") UUID storyId, @Param("delta") int delta);

    /** Author ids with at least one live story, restricted to a candidate set. One query for the tray. */
    @Query("""
            SELECT DISTINCT s.authorId FROM StoryEntity s
             WHERE s.authorId IN :authorIds AND s.deletedAt IS NULL AND s.expiresAt > :now
            """)
    List<UUID> findAuthorsWithLiveStories(@Param("authorIds") Collection<UUID> authorIds,
                                          @Param("now") Instant now);
}
