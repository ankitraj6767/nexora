package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.PostEntity;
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
public interface PostRepository extends JpaRepository<PostEntity, UUID> {

    /**
     * A single live post.
     *
     * <p>Filters {@code deletedAt IS NULL} in the query. A caller that fetched a deleted post and then
     * remembered to check would work; a caller that forgot would serve removed content, and that has to be
     * impossible rather than merely unlikely. The visibility evaluator checks deletion too — belt and
     * braces, because the two protect against different mistakes.
     */
    @Query("SELECT p FROM PostEntity p WHERE p.id = :id AND p.deletedAt IS NULL")
    Optional<PostEntity> findLive(@Param("id") UUID id);

    /** Includes soft-deleted rows. For the author's own deletion flow and for appeals. */
    @Query("SELECT p FROM PostEntity p WHERE p.id = :id")
    Optional<PostEntity> findIncludingDeleted(@Param("id") UUID id);

    /**
     * An author's timeline, first page.
     *
     * <p>Keyset pagination, never offset: {@code OFFSET 10000} makes PostgreSQL walk and discard ten
     * thousand rows, and it silently skips or repeats items when something is inserted mid-scroll — which
     * on a timeline is constant ({@code CANONICAL_DECISIONS.md} §3).
     *
     * <h2>Why first page and next page are separate queries</h2>
     * The obvious single query, {@code AND (:before IS NULL OR p.createdAt < :before)}, does not work on
     * PostgreSQL. The driver sends an untyped null and the server refuses with
     * <em>"could not determine data type of parameter"</em>, so the endpoint returns 500 for every first
     * page — the most common request there is. Two queries also give the planner a first-page predicate
     * with nothing dead in it, which is the shape the partial index was built for.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findAuthorTimelineFirstPage(@Param("authorId") UUID authorId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.createdAt < :before
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findAuthorTimelineAfter(@Param("authorId") UUID authorId,
                                             @Param("before") Instant before,
                                             Limit limit);

    /** Dispatches on the cursor so callers do not repeat the branch. */
    default List<PostEntity> findAuthorTimeline(UUID authorId, Instant before, Limit limit) {
        return before == null
                ? findAuthorTimelineFirstPage(authorId, limit)
                : findAuthorTimelineAfter(authorId, before, limit);
    }

    /**
     * Recent public posts, first page.
     *
     * <p>Backs the signed-out discover surface. {@code audience = 'PUBLIC'} is in the query, not just in
     * the privacy gate, so a non-public post cannot reach an anonymous reader even if the gate were
     * bypassed. The index is partial on exactly this predicate, so it is also the fastest form.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.audience = 'PUBLIC'
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findPublicRecentFirstPage(Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.audience = 'PUBLIC'
               AND p.createdAt < :before
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findPublicRecentAfter(@Param("before") Instant before, Limit limit);

    default List<PostEntity> findPublicRecent(Instant before, Limit limit) {
        return before == null
                ? findPublicRecentFirstPage(limit)
                : findPublicRecentAfter(before, limit);
    }

    /** Batch hydration by id, preserving nothing about order — the caller re-orders. */
    @Query("SELECT p FROM PostEntity p WHERE p.id IN :ids AND p.deletedAt IS NULL")
    List<PostEntity> findAllLiveByIdIn(@Param("ids") Collection<UUID> ids);

    /**
     * Near-duplicate detection across accounts.
     *
     * <p>Exact SimHash equality only, which catches copy-paste spam rings. Hamming-distance search needs
     * either a specialised index or a full scan, so it belongs in a worker rather than on the write path
     * where this is called.
     */
    @Query("""
            SELECT COUNT(p) FROM PostEntity p
             WHERE p.simhash = :simhash
               AND p.authorId <> :authorId
               AND p.createdAt > :since
               AND p.deletedAt IS NULL
            """)
    long countRecentDuplicatesByOthers(@Param("simhash") Long simhash,
                                       @Param("authorId") UUID authorId,
                                       @Param("since") Instant since);

    @Query("""
            SELECT COUNT(p) FROM PostEntity p
             WHERE p.authorId = :authorId AND p.deletedAt IS NULL AND p.state = 'PUBLISHED'
            """)
    long countLiveByAuthor(@Param("authorId") UUID authorId);

    /**
     * Adjusts the denormalised reaction counter.
     *
     * <p>A targeted increment rather than load-mutate-save, so two concurrent reactions cannot both read
     * the same value and both write value+1. The sharded table is the contention-free source of truth for
     * a viral post; this column is the cheap read for the common case.
     */
    @Modifying
    @Query(value = """
            UPDATE posts_post
               SET reaction_count = GREATEST(0, reaction_count + :delta)
             WHERE id = :postId
            """, nativeQuery = true)
    int adjustReactionCount(@Param("postId") UUID postId, @Param("delta") int delta);

    @Modifying
    @Query(value = """
            UPDATE posts_post
               SET comment_count = GREATEST(0, comment_count + :delta)
             WHERE id = :postId
            """, nativeQuery = true)
    int adjustCommentCount(@Param("postId") UUID postId, @Param("delta") int delta);
}
