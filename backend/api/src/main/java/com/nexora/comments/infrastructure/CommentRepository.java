package com.nexora.comments.infrastructure;

import com.nexora.comments.domain.CommentEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface CommentRepository extends JpaRepository<CommentEntity, UUID> {

    /** Same transaction-scoped post lock for every comment writer and the account-erasure store. */
    String POST_WRITE_LOCK_SQL = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:comments:post-write:v1:', CAST(:postId AS text)), 0))
            """;

    @Query(value = POST_WRITE_LOCK_SQL, nativeQuery = true)
    Integer lockPostWrites(@Param("postId") UUID postId);

    /** The surviving live direct parent only; caller already holds the shared post mutation lock. */
    String REPLY_COUNT_DELTA_SQL = """
            UPDATE comments_comment SET reply_count = GREATEST(0, reply_count + :delta)
             WHERE id = :parentId AND post_id = :postId AND deleted_at IS NULL
            """;

    @Modifying(flushAutomatically = true)
    @Query(value = REPLY_COUNT_DELTA_SQL, nativeQuery = true)
    int adjustReplyCount(@Param("postId") UUID postId, @Param("parentId") UUID parentId, @Param("delta") int delta);

    /** Scalar locator only; do not load a managed comment before acquiring its post write lock. */
    @Query("SELECT c.postId FROM CommentEntity c WHERE c.id = :id AND c.deletedAt IS NULL")
    Optional<UUID> findLivePostId(@Param("id") UUID id);

    @Query("SELECT c FROM CommentEntity c WHERE c.id = :id AND c.deletedAt IS NULL")
    Optional<CommentEntity> findLive(@Param("id") UUID id);

    /**
     * Top-level comments on a post, oldest first.
     *
     * <p>Oldest first, unlike almost every other list in the product. A comment thread read newest-first is
     * incoherent — replies appear before what they reply to — and conversation is the thing this surface is
     * for.
     *
     * <p>Includes {@code HELD} and {@code HIDDEN} rows, filtered per viewer in the service. Filtering here
     * would need the viewer id in every query and would still be wrong: a held comment is visible to its own
     * author, so the row has to be fetched to know whether to show it.
     */
    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId
               AND c.depth = 0
               AND c.deletedAt IS NULL
             ORDER BY c.pinnedAt DESC NULLS LAST, c.createdAt ASC
            """)
    List<CommentEntity> findTopLevelFirstPage(@Param("postId") UUID postId, Limit limit);

    /**
     * The next page of top-level comments.
     *
     * <p>Separate from the first page rather than {@code (:after IS NULL OR ...)}, which PostgreSQL rejects
     * with "could not determine data type of parameter" and which cost a 500 on every first page elsewhere in
     * this codebase before it was caught.
     */
    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId
               AND c.depth = 0
               AND c.deletedAt IS NULL
               AND c.createdAt > :after
             ORDER BY c.createdAt ASC
            """)
    List<CommentEntity> findTopLevelAfter(@Param("postId") UUID postId,
                                          @Param("after") Instant after,
                                          Limit limit);

    default List<CommentEntity> findTopLevel(UUID postId, Instant after, Limit limit) {
        return after == null
                ? findTopLevelFirstPage(postId, limit)
                : findTopLevelAfter(postId, after, limit);
    }

    /**
     * Every reply in one thread, in one indexed scan.
     *
     * <p>This is what the denormalised {@code rootCommentId} buys: a thread of any depth is a single range
     * scan rather than a recursive query issued once per level.
     */
    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.rootCommentId = :rootCommentId
               AND c.deletedAt IS NULL
             ORDER BY c.createdAt ASC
            """)
    List<CommentEntity> findThread(@Param("rootCommentId") UUID rootCommentId, Limit limit);

    /** Replies to several roots at once, so a page of threads costs one query. */
    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.rootCommentId IN :rootIds
               AND c.deletedAt IS NULL
             ORDER BY c.createdAt ASC
            """)
    List<CommentEntity> findRepliesForRoots(@Param("rootIds") java.util.Collection<UUID> rootIds);

    // ------------------------------------------------------------------ sorted, keyset-paged roots
    //
    // One query per (sort, first page | next page), for the reason findTopLevelAfter gives: a nullable cursor
    // parameter in one query is refused by PostgreSQL. Every form excludes pinned roots, because a pin leads the
    // first page by construction and must not appear a second time further down.
    //
    // The keyset carries the id as a tiebreaker. created_at alone would skip or repeat roots written in the same
    // microsecond — rare on one post, and exactly the kind of rare that a busy thread produces.
    // Served by comments_comment_post_root_order_idx and comments_comment_post_root_liked_idx (V1029).

    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId AND c.depth = 0 AND c.deletedAt IS NULL AND c.pinnedAt IS NULL
             ORDER BY c.createdAt ASC, c.id ASC
            """)
    List<CommentEntity> findRootsOldestFirst(@Param("postId") UUID postId, Limit limit);

    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId AND c.depth = 0 AND c.deletedAt IS NULL AND c.pinnedAt IS NULL
               AND (c.createdAt > :createdAt OR (c.createdAt = :createdAt AND c.id > :id))
             ORDER BY c.createdAt ASC, c.id ASC
            """)
    List<CommentEntity> findRootsOldestAfter(@Param("postId") UUID postId,
                                             @Param("createdAt") Instant createdAt,
                                             @Param("id") UUID id,
                                             Limit limit);

    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId AND c.depth = 0 AND c.deletedAt IS NULL AND c.pinnedAt IS NULL
             ORDER BY c.createdAt DESC, c.id DESC
            """)
    List<CommentEntity> findRootsNewestFirst(@Param("postId") UUID postId, Limit limit);

    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId AND c.depth = 0 AND c.deletedAt IS NULL AND c.pinnedAt IS NULL
               AND (c.createdAt < :createdAt OR (c.createdAt = :createdAt AND c.id < :id))
             ORDER BY c.createdAt DESC, c.id DESC
            """)
    List<CommentEntity> findRootsNewestAfter(@Param("postId") UUID postId,
                                             @Param("createdAt") Instant createdAt,
                                             @Param("id") UUID id,
                                             Limit limit);

    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId AND c.depth = 0 AND c.deletedAt IS NULL AND c.pinnedAt IS NULL
             ORDER BY c.reactionCount DESC, c.createdAt DESC, c.id DESC
            """)
    List<CommentEntity> findRootsMostLikedFirst(@Param("postId") UUID postId, Limit limit);

    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId AND c.depth = 0 AND c.deletedAt IS NULL AND c.pinnedAt IS NULL
               AND (c.reactionCount < :reactions
                    OR (c.reactionCount = :reactions AND c.createdAt < :createdAt)
                    OR (c.reactionCount = :reactions AND c.createdAt = :createdAt AND c.id < :id))
             ORDER BY c.reactionCount DESC, c.createdAt DESC, c.id DESC
            """)
    List<CommentEntity> findRootsMostLikedAfter(@Param("postId") UUID postId,
                                                @Param("reactions") int reactions,
                                                @Param("createdAt") Instant createdAt,
                                                @Param("id") UUID id,
                                                Limit limit);

    /**
     * Which of these roots the given account has replied under. One query for a whole candidate set.
     *
     * <p>Feeds the {@code RELEVANT} order's author-reply boost. Only published replies count: a held or hidden
     * reply is not something readers can see the author took part in.
     */
    @Query("""
            SELECT DISTINCT c.rootCommentId FROM CommentEntity c
             WHERE c.rootCommentId IN :rootIds
               AND c.authorId = :authorId
               AND c.state = 'PUBLISHED'
               AND c.deletedAt IS NULL
            """)
    List<UUID> findRootsRepliedToBy(@Param("rootIds") java.util.Collection<UUID> rootIds,
                                    @Param("authorId") UUID authorId);

    /** The post author's approval queue. */
    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId
               AND c.state = 'HELD'
               AND c.deletedAt IS NULL
             ORDER BY c.createdAt ASC
            """)
    List<CommentEntity> findHeld(@Param("postId") UUID postId, Limit limit);

    /**
     * Whatever is currently pinned on a post.
     *
     * <p>Returns a list although the product allows one pin, because the product rule is enforced in the service
     * and this query's job is to report what the table actually holds. A method returning {@code Optional} would
     * quietly discard a second pinned row if one ever existed — through a lost race, or a restore, or a future
     * change of rule — and the visible result would be two comments at the top of the thread that the unpin path
     * could only fix one at a time.
     *
     * <p>Not filtered on state. A pinned comment that has since been hidden still needs unpinning when a new pin
     * replaces it, and filtering it out here would leave the row pinned for ever.
     */
    @Query("""
            SELECT c FROM CommentEntity c
             WHERE c.postId = :postId
               AND c.pinnedAt IS NOT NULL
               AND c.deletedAt IS NULL
            """)
    List<CommentEntity> findPinned(@Param("postId") UUID postId);

    @Query("""
            SELECT COUNT(c) FROM CommentEntity c
             WHERE c.postId = :postId AND c.state = 'PUBLISHED' AND c.deletedAt IS NULL
            """)
    long countPublished(@Param("postId") UUID postId);

    /**
     * How many comments this actor has written on this post recently.
     *
     * <p>A per-thread brake distinct from the global comment limiter: forty comments spread over the platform
     * is a busy day, and forty on one person's post is a pile-on.
     */
    @Query("""
            SELECT COUNT(c) FROM CommentEntity c
             WHERE c.postId = :postId
               AND c.authorId = :authorId
               AND c.createdAt > :since
            """)
    long countByActorOnPostSince(@Param("postId") UUID postId,
                                 @Param("authorId") UUID authorId,
                                 @Param("since") Instant since);

    /** Targeted counter adjustment, so two concurrent reactions cannot both write the same value. */
    @org.springframework.data.jpa.repository.Modifying
    @Query(value = """
            UPDATE comments_comment
               SET reaction_count = GREATEST(0, reaction_count + :delta)
             WHERE id = :commentId
            """, nativeQuery = true)
    int adjustReactionCount(@Param("commentId") UUID commentId, @Param("delta") int delta);
}
