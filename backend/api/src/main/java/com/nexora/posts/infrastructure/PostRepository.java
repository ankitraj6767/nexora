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

    // ------------------------------------------------------------------ page posts

    /**
     * A page's posts, newest first.
     *
     * <p>Served by {@code posts_post_page_idx} from {@code V1005}, whose predicate is
     * {@code author_page_id IS NOT NULL AND deleted_at IS NULL} — the index has been there since the column was,
     * waiting for a write path.
     *
     * <p>Split into first-page and next-page forms for the reason given on the author timeline above: the
     * combined {@code AND (:before IS NULL OR p.createdAt < :before)} sends an untyped null that PostgreSQL
     * refuses, so the endpoint 500s on its first request and works on every one after it.
     *
     * <p>No {@code state} predicate beyond {@code PUBLISHED} is needed and none is possible to skip:
     * {@code posts_post_page_not_in_community} means a page post can never be {@code PENDING_APPROVAL}, so this
     * filter is here for the scheduled and draft states rather than for an approval queue that cannot exist.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorPageId = :pageId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findPageTimelineFirstPage(@Param("pageId") UUID pageId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorPageId = :pageId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.createdAt < :before
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findPageTimelineAfter(@Param("pageId") UUID pageId,
                                           @Param("before") Instant before,
                                           Limit limit);

    /** Dispatches on the cursor so callers do not repeat the branch. */
    default List<PostEntity> findPageTimeline(UUID pageId, Instant before, Limit limit) {
        return before == null
                ? findPageTimelineFirstPage(pageId, limit)
                : findPageTimelineAfter(pageId, before, limit);
    }

    /**
     * Live post count for one page. The "posts" number on a page's own header.
     *
     * <p>Counted rather than denormalised onto {@code pages_page}, unlike the follower count. A follower count is
     * read on every card in every discovery list and is worth a column; a post count is read once, on the page
     * itself, and a column would be a second thing for the delete path to keep in step across a module boundary.
     */
    @Query("""
            SELECT COUNT(p) FROM PostEntity p
             WHERE p.authorPageId = :pageId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
            """)
    long countLiveByPage(@Param("pageId") UUID pageId);

    /**
     * Engagement totals across one page's live posts, for the creator dashboard.
     *
     * <p>One row, computed in the database. The alternative — loading a page's posts and summing in Java — is
     * unbounded in the number of posts, which is the one dimension of a successful page that grows without limit.
     *
     * <p>{@code COALESCE} because {@code SUM} over no rows is null, and a page that has published nothing must
     * report zeros rather than fail. A new page is the common case for this query, not an edge.
     *
     * <p>A constructor expression rather than an {@code Object[]}: an array of five aggregates is five chances to
     * read the wrong index, and Hibernate's array-versus-list-of-array return shape for a single-row aggregate is
     * a well-known source of {@code ClassCastException} at runtime rather than at compile time.
     */
    @Query("""
            SELECT new com.nexora.posts.infrastructure.PageEngagementRow(
                       COALESCE(SUM(p.reactionCount), 0L),
                       COALESCE(SUM(p.commentCount), 0L),
                       COALESCE(SUM(p.shareCount), 0L),
                       COALESCE(SUM(p.impressionCount), 0L),
                       COUNT(p))
              FROM PostEntity p
             WHERE p.authorPageId = :pageId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.createdAt >= :since
            """)
    PageEngagementRow sumEngagementByPage(@Param("pageId") UUID pageId, @Param("since") Instant since);

    // ------------------------------------------------------------------ community posts

    /**
     * A community's posts, newest first, first page.
     *
     * <p>Split into first-page and next-page forms for the same reason the author timeline is, and it is worth
     * repeating rather than cross-referencing because the combined form is what somebody naturally writes: a
     * single {@code AND (:before IS NULL OR p.createdAt < :before)} sends an untyped null that PostgreSQL
     * refuses, so the endpoint 500s on its first page and works on every subsequent one — which is the hardest
     * possible shape to notice in testing.
     *
     * <p>{@code state = 'PUBLISHED'} matches {@code posts_post_community_feed_idx}'s predicate exactly, so a
     * post awaiting approval is not in the index this reads rather than merely being filtered from it.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.communityId = :communityId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findCommunityTimelineFirstPage(@Param("communityId") UUID communityId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.communityId = :communityId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.createdAt < :before
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findCommunityTimelineAfter(@Param("communityId") UUID communityId,
                                                @Param("before") Instant before,
                                                Limit limit);

    /** Dispatches on the cursor so callers do not repeat the branch. */
    default List<PostEntity> findCommunityTimeline(UUID communityId, Instant before, Limit limit) {
        return before == null
                ? findCommunityTimelineFirstPage(communityId, limit)
                : findCommunityTimelineAfter(communityId, before, limit);
    }

    /**
     * One community's approval queue, oldest first.
     *
     * <p>Ascending, unlike every other post query here: a queue is work to be done, and the author who has
     * waited longest should be decided first. Served by {@code posts_post_community_pending_idx}, which exists
     * because the feed index's predicate pins {@code state = 'PUBLISHED'} and therefore cannot answer this at
     * all.
     *
     * <p>No cursor. A queue that needs paging is a queue nobody is working, and the bounded read makes the
     * "how many are waiting" count below affordable.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.communityId = :communityId
               AND p.deletedAt IS NULL
               AND p.state = 'PENDING_APPROVAL'
             ORDER BY p.createdAt ASC
            """)
    List<PostEntity> findCommunityPending(@Param("communityId") UUID communityId, Limit limit);

    /** How many posts are waiting on a moderator, for the queue badge. */
    @Query("""
            SELECT COUNT(p) FROM PostEntity p
             WHERE p.communityId = :communityId
               AND p.deletedAt IS NULL
               AND p.state = 'PENDING_APPROVAL'
            """)
    long countCommunityPending(@Param("communityId") UUID communityId);

    /**
     * The caller's own held posts, across every community, newest first.
     *
     * <p>Keyed by author rather than by community because that is the question the author's own surface asks:
     * "what of mine is waiting, anywhere". Served by {@code posts_post_author_pending_idx}.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.state = 'PENDING_APPROVAL'
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findAuthorPending(@Param("authorId") UUID authorId, Limit limit);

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

    /**
     * Moves the share counter on the original.
     *
     * <p>{@code GREATEST(0, …)} for the same reason as the other two counters: a decrement that outruns the
     * increments must floor at zero rather than render "-1 shares". Native and atomic, so two people
     * resharing at once do not read-modify-write over each other.
     */
    @Modifying
    @Query(value = """
            UPDATE posts_post
               SET share_count = GREATEST(0, share_count + :delta)
             WHERE id = :postId
            """, nativeQuery = true)
    int adjustShareCount(@Param("postId") UUID postId, @Param("delta") int delta);

    /**
     * This author's existing plain repost of a given original, if any.
     *
     * <p>Scoped to {@code REPOST} on purpose: it is what makes reposting idempotent, and quotes must be
     * excluded because two quotes of the same post are two different posts — they carry different words.
     *
     * <p>There is no unique index behind this, so it is a check-then-act and two simultaneous reposts could
     * both pass. The consequence is a duplicate row and a share count of 2, not corruption, and adding the
     * index would need a migration for a race a single user cannot realistically lose against themselves.
     * Recorded in {@code TODO.md}.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.originalPostId = :originalPostId
               AND p.kind = 'REPOST'
               AND p.deletedAt IS NULL
            """)
    Optional<PostEntity> findRepostBy(@Param("authorId") UUID authorId,
                                      @Param("originalPostId") UUID originalPostId);

    /** Live originals for a page of shares, so the embedded view costs one query for the page. */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.id IN :ids AND p.deletedAt IS NULL
            """)
    List<PostEntity> findOriginalsByIdIn(@Param("ids") Collection<UUID> ids);
}
