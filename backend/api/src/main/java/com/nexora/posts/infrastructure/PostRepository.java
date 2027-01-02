package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.PostEntity;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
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

    /** Narrow scalar read of the canonical companion; no post content crosses the module boundary. */
    @Query("""
            SELECT p.audience FROM PostEntity p
             WHERE p.id = :postId AND p.authorId = :authorId
               AND p.kind = 'SHORT_VIDEO' AND p.state = 'PUBLISHED' AND p.deletedAt IS NULL
               AND p.authorPageId IS NULL AND p.communityId IS NULL AND p.eventId IS NULL
            """)
    Optional<String> currentShortVideoAudience(@Param("postId") UUID postId, @Param("authorId") UUID authorId);

    /** Serializes a community moderator's held-post decision with every competing decision on that row.
     * Scope the lock by community, and exclude deleted rows, so a moderator cannot lock another queue's post.
     * The following entity read is made only after the lock, with the committed state visible in this transaction.
     */
    @Query(value = """
            SELECT id FROM posts_post
             WHERE id = :id AND community_id = :communityId AND deleted_at IS NULL
               FOR UPDATE
            """, nativeQuery = true)
    List<UUID> lockCommunityPost(@Param("communityId") UUID communityId, @Param("id") UUID id);

    /** Event managers share the author's post row lock, scoped to this live discussion entry. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM PostEntity p WHERE p.id = :id AND p.eventId = :eventId AND p.deletedAt IS NULL")
    Optional<PostEntity> findEventLiveForUpdate(@Param("id") UUID id, @Param("eventId") UUID eventId);

    /** Load the author's current live post under the same row lock as scheduler and community decisions. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM PostEntity p WHERE p.id = :id AND p.authorId = :authorId AND p.deletedAt IS NULL")
    Optional<PostEntity> findOwnedLiveForUpdate(@Param("id") UUID id, @Param("authorId") UUID authorId);

    /** Retire only this community post's pin under its existing owned post row lock. */
    @Modifying
    @Query(value = "DELETE FROM posts_community_pin WHERE community_id=:communityId AND post_id=:postId",
            nativeQuery = true)
    int retireCommunityPin(@Param("communityId") UUID communityId, @Param("postId") UUID postId);

    /** Only the page id, before the service confirms the caller is a page administrator. */
    @Query("SELECT p.authorPageId FROM PostEntity p WHERE p.id = :id AND p.deletedAt IS NULL AND p.authorPageId IS NOT NULL")
    Optional<UUID> findLivePageId(@Param("id") UUID id);

    /** A verified page administrator can remove a page's post, using the same lock as its author. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM PostEntity p WHERE p.id = :id AND p.authorPageId = :pageId AND p.deletedAt IS NULL")
    Optional<PostEntity> findPageLiveForUpdate(@Param("id") UUID id, @Param("pageId") UUID pageId);


    /**
     * Id and body of live posts, for keyword matching ({@code MutedKeywordFilter}). A projection: the filter needs
     * two columns, and a feed page of entities would hydrate every other one for nothing.
     */
    @Query("""
            SELECT p.id, p.body FROM PostEntity p
             WHERE p.id IN :ids AND p.deletedAt IS NULL AND p.authorId <> :viewerId AND p.body IS NOT NULL
            """)
    java.util.List<Object[]> findLiveBodiesExcludingAuthor(@Param("ids") java.util.Collection<UUID> ids,
                                                          @Param("viewerId") UUID viewerId);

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
               AND p.archivedAt IS NULL
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findAuthorTimelineFirstPage(@Param("authorId") UUID authorId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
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

    /** Additive author timeline keyset, preserving the legacy selection and the full native tuple. */
    @Query(value = """
            SELECT p.* FROM posts_post p WHERE p.author_id=:authorId
              AND p.deleted_at IS NULL AND p.state='PUBLISHED' AND p.archived_at IS NULL
            ORDER BY p.created_at DESC,p.id DESC LIMIT :size
            """, nativeQuery = true)
    List<PostEntity> findAuthorTimelineKeysetFirst(@Param("authorId") UUID authorId, @Param("size") int size);

    @Query(value = """
            SELECT p.* FROM posts_post p WHERE p.author_id=:authorId
              AND p.deleted_at IS NULL AND p.state='PUBLISHED' AND p.archived_at IS NULL
              AND (p.created_at,p.id)<(:before,:beforeId)
            ORDER BY p.created_at DESC,p.id DESC LIMIT :size
            """, nativeQuery = true)
    List<PostEntity> findAuthorTimelineKeysetAfter(@Param("authorId") UUID authorId,
            @Param("before") Instant before, @Param("beforeId") UUID beforeId, @Param("size") int size);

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
               AND p.archivedAt IS NULL
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findPageTimelineFirstPage(@Param("pageId") UUID pageId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorPageId = :pageId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.createdAt < :before
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findPageTimelineAfter(@Param("pageId") UUID pageId,
                                           @Param("before") Instant before,
                                           Limit limit);

    /** Additive signed timeline: exact descending timestamp and UUID order; legacy timestamp API remains. */
    @Query(value = """
            SELECT p.* FROM posts_post p WHERE p.author_page_id=:pageId
              AND p.deleted_at IS NULL AND p.state='PUBLISHED' AND p.archived_at IS NULL
            ORDER BY p.created_at DESC,p.id DESC LIMIT :size
            """, nativeQuery = true)
    List<PostEntity> findPageTimelineKeysetFirst(@Param("pageId") UUID pageId, @Param("size") int size);

    /** Tuple comparison lets PostgreSQL seek both index keys rather than scan an entire timestamp tie. */
    @Query(value = """
            SELECT p.* FROM posts_post p WHERE p.author_page_id=:pageId
              AND p.deleted_at IS NULL AND p.state='PUBLISHED' AND p.archived_at IS NULL
              AND (p.created_at,p.id)<(:before,:beforeId)
            ORDER BY p.created_at DESC,p.id DESC LIMIT :size
            """, nativeQuery = true)
    List<PostEntity> findPageTimelineKeysetAfter(@Param("pageId") UUID pageId, @Param("before") Instant before,
                                                 @Param("beforeId") UUID beforeId, @Param("size") int size);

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
               AND p.archivedAt IS NULL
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
               AND p.archivedAt IS NULL
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findCommunityTimelineFirstPage(@Param("communityId") UUID communityId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.communityId = :communityId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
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
               AND p.archivedAt IS NULL
               AND p.audience = 'PUBLIC'
             ORDER BY p.createdAt DESC
            """)
    List<PostEntity> findPublicRecentFirstPage(Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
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

    // ------------------------------------------------------------------ profile tabs
    //
    // Keyset on (created_at, id), newest first, with the id as the tiebreaker the older timeline queries lack.
    // First page and next page are separate for the untyped-null reason given on findAuthorTimelineFirstPage.

    /**
     * An author's posts that carry photos, videos or GIFs — the profile's media tab.
     *
     * <p>By {@code kind} rather than by probing {@code posts_media}: every visual kind is derived from what was
     * actually attached at publish time ({@code PostService.create}), so the kind already answers the question and
     * the query stays on {@code posts_post_author_keyset_idx}. {@code SHORT_VIDEO} companion posts are included —
     * a short video is a video on the author's profile.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.kind IN ('IMAGE', 'GALLERY', 'VIDEO', 'GIF', 'SHORT_VIDEO')
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findAuthorMediaFirstPage(@Param("authorId") UUID authorId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.kind IN ('IMAGE', 'GALLERY', 'VIDEO', 'GIF', 'SHORT_VIDEO')
               AND (p.createdAt < :createdAt OR (p.createdAt = :createdAt AND p.id < :id))
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findAuthorMediaAfter(@Param("authorId") UUID authorId,
                                          @Param("createdAt") Instant createdAt,
                                          @Param("id") UUID id,
                                          Limit limit);

    /**
     * Posts that mention an account — the profile's tagged tab.
     *
     * <p>Resolved mentions only. A mention that did not resolve, or that the target's own privacy settings
     * declined, is plain text in somebody's post and tags nobody. The account's own posts are excluded: a post
     * mentioning yourself is on your timeline already.
     *
     * <p>Candidates only. Every row still goes through the per-viewer gate, and the service drops posts by
     * authors the mentioned account has a block with.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.authorId <> :userId
               AND EXISTS (SELECT 1 FROM PostEntityRef e
                            WHERE e.postId = p.id AND e.kind = 'MENTION'
                              AND e.resolved = true AND e.targetUserId = :userId)
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findMentioningFirstPage(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.authorId <> :userId
               AND EXISTS (SELECT 1 FROM PostEntityRef e
                            WHERE e.postId = p.id AND e.kind = 'MENTION'
                              AND e.resolved = true AND e.targetUserId = :userId)
               AND (p.createdAt < :createdAt OR (p.createdAt = :createdAt AND p.id < :id))
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findMentioningAfter(@Param("userId") UUID userId,
                                         @Param("createdAt") Instant createdAt,
                                         @Param("id") UUID id,
                                         Limit limit);

    // ------------------------------------------------------------------ hashtag timeline

    /**
     * Published posts carrying a hashtag, newest first — {@code GET /hashtags/{tag}/posts}.
     *
     * <p>Through {@code posts_entity} ({@code kind = 'HASHTAG'}), which is where a post's tags are recorded at publish
     * time; {@code posts_entity_hashtag_idx} ({@code hashtag, post_id}) answers the {@code EXISTS}. There is no
     * separate post-to-tag table, and {@code posts_hashtag} is the registry of tags rather than of their uses.
     *
     * <p>{@code audiences} is in the query rather than left to the gate, for the reason
     * {@link #findPublicRecentFirstPage} gives: an anonymous caller passes {@code PUBLIC} alone, so a non-public post
     * cannot reach them even if the gate were bypassed. Candidates only — every row is still gated per viewer.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.audience IN :audiences
               AND EXISTS (SELECT 1 FROM PostEntityRef e
                            WHERE e.postId = p.id AND e.kind = 'HASHTAG' AND e.hashtag = :tag)
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findTaggedWithFirstPage(@Param("tag") String tag,
                                             @Param("audiences") Collection<String> audiences,
                                             Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.audience IN :audiences
               AND EXISTS (SELECT 1 FROM PostEntityRef e
                            WHERE e.postId = p.id AND e.kind = 'HASHTAG' AND e.hashtag = :tag)
               AND (p.createdAt < :createdAt OR (p.createdAt = :createdAt AND p.id < :id))
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findTaggedWithAfter(@Param("tag") String tag,
                                         @Param("audiences") Collection<String> audiences,
                                         @Param("createdAt") Instant createdAt,
                                         @Param("id") UUID id,
                                         Limit limit);

    // ------------------------------------------------------------------ insights

    /**
     * Plain reposts and quotes of one post, live only, in one row: {@code [reposts, quotes]}.
     *
     * <p>Counted rather than read from {@code share_count}, which is one number for both kinds. Served by
     * {@code posts_post_original_idx}.
     */
    @Query("""
            SELECT new com.nexora.posts.infrastructure.ShareBreakdownRow(
                       COALESCE(SUM(CASE WHEN p.kind = 'REPOST' THEN 1 ELSE 0 END), 0L),
                       COALESCE(SUM(CASE WHEN p.kind = 'QUOTE' THEN 1 ELSE 0 END), 0L))
              FROM PostEntity p
             WHERE p.originalPostId = :postId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
            """)
    ShareBreakdownRow countSharesOf(@Param("postId") UUID postId);

    // ------------------------------------------------------------------ scheduled posts

    /** The author's own scheduled posts, soonest first. Served by {@code posts_post_author_scheduled_idx}. */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.state = 'SCHEDULED'
             ORDER BY p.scheduledFor ASC, p.id ASC
            """)
    List<PostEntity> findAuthorScheduledFirstPage(@Param("authorId") UUID authorId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.state = 'SCHEDULED'
               AND (p.scheduledFor > :scheduledFor OR (p.scheduledFor = :scheduledFor AND p.id > :id))
             ORDER BY p.scheduledFor ASC, p.id ASC
            """)
    List<PostEntity> findAuthorScheduledAfter(@Param("authorId") UUID authorId,
                                              @Param("scheduledFor") Instant scheduledFor,
                                              @Param("id") UUID id,
                                              Limit limit);

    /** How many posts the author has waiting, for the per-account cap. */
    @Query("""
            SELECT COUNT(p) FROM PostEntity p
             WHERE p.authorId = :authorId AND p.deletedAt IS NULL AND p.state = 'SCHEDULED'
            """)
    long countAuthorScheduled(@Param("authorId") UUID authorId);

    /**
     * Claims due scheduled posts for publication.
     *
     * <p>{@code FOR UPDATE SKIP LOCKED}, so two publisher instances — the API and the workers process both run
     * the job when enabled — each take a disjoint batch instead of contending for the same rows or, worse,
     * publishing one post twice. The lock is held until the claiming transaction commits, which is also the
     * transaction that flips the state, so a row is never visible as claimed-but-still-scheduled to anybody.
     * Served by {@code posts_post_scheduled_idx} (V1005).
     */
    @Query(value = """
            SELECT id FROM posts_post
             WHERE state = 'SCHEDULED'
               AND deleted_at IS NULL
               AND scheduled_for <= :now
             ORDER BY scheduled_for, id
             LIMIT :limit
               FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<UUID> claimDueScheduled(@Param("now") Instant now, @Param("limit") int limit);

    /** Due scheduled post ids, unlocked — the publisher's per-post isolation path reads these, then claims one each. */
    @Query(value = """
            SELECT id FROM posts_post
             WHERE state = 'SCHEDULED'
               AND deleted_at IS NULL
               AND scheduled_for <= :now
             ORDER BY scheduled_for, id
             LIMIT :limit
            """, nativeQuery = true)
    List<UUID> findDueScheduledIds(@Param("now") Instant now, @Param("limit") int limit);

    /** Claims one due scheduled post, skipping it when another publisher holds it. */
    @Query(value = """
            SELECT id FROM posts_post
             WHERE id = :id
               AND state = 'SCHEDULED'
               AND deleted_at IS NULL
               AND scheduled_for <= :now
               FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<UUID> claimDueScheduledOne(@Param("id") UUID id, @Param("now") Instant now);

    /**
     * Locks one scheduled post for an author-initiated publish, reschedule, or cancellation.
     *
     * <p>A plain {@code FOR UPDATE}, not {@code SKIP LOCKED}: when the publisher holds the row the author's request
     * should wait the few milliseconds it takes to commit and then find the post already published, rather than
     * skip it and report that it does not exist.
     */
    @Query(value = """
            SELECT id FROM posts_post
             WHERE id = :id AND state = 'SCHEDULED' AND deleted_at IS NULL
               FOR UPDATE
            """, nativeQuery = true)
    List<UUID> lockScheduled(@Param("id") UUID id);

    /**
     * Flips a scheduled post to published, stamping {@code created_at} with the moment of publication.
     *
     * <p>{@code created_at} moves because every timeline, feed and cursor in the product orders by it, and a post
     * scheduled a week ago would otherwise publish straight into last week — below the fold of every follower's
     * feed, which is not what scheduling it meant. {@code scheduled_for} is cleared because
     * {@code posts_post_scheduled_pair} requires it to be null outside {@code SCHEDULED}.
     *
     * <p>Native because {@code created_at} is not updatable through the entity, deliberately: this is the one
     * transition allowed to move it. Guarded on the state, so a second call is a no-op returning 0 — which is what
     * makes publishing idempotent.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
            UPDATE posts_post
               SET state = 'PUBLISHED', scheduled_for = NULL, created_at = :now
             WHERE id = :id AND state = 'SCHEDULED' AND deleted_at IS NULL
            """, nativeQuery = true)
    int publishScheduled(@Param("id") UUID id, @Param("now") Instant now);

    /** Defers a due post whose author is currently restricted from posting. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
            UPDATE posts_post SET scheduled_for = :until
             WHERE id = :id AND state = 'SCHEDULED' AND deleted_at IS NULL
            """, nativeQuery = true)
    int deferScheduled(@Param("id") UUID id, @Param("until") Instant until);

    /** A failed, unlocked attempt may postpone only a post still due when this update gets the row. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
            UPDATE posts_post SET scheduled_for = :until
             WHERE id = :id AND state = 'SCHEDULED' AND deleted_at IS NULL AND scheduled_for <= :now
            """, nativeQuery = true)
    int deferDueScheduledAfterFailure(@Param("id") UUID id, @Param("now") Instant now,
                                       @Param("until") Instant until);

    // ------------------------------------------------------------------ feed candidates

    /**
     * Posts in a set of communities, newest first — candidates for the communities feed.
     *
     * <p>Served by {@code posts_post_community_feed_idx}. The set is the viewer's own active memberships, bounded
     * by the caller, and every row is re-gated during hydration: a community's container rule and each author's
     * audience still apply.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.communityId IN :communityIds
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findCommunitiesFirstPage(@Param("communityIds") Collection<UUID> communityIds, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.communityId IN :communityIds
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.createdAt < :before
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findCommunitiesBefore(@Param("communityIds") Collection<UUID> communityIds,
                                           @Param("before") Instant before,
                                           Limit limit);

    /** Exact native chronological tuple for the additive Communities feed. */
    @Query(value = """
            SELECT * FROM posts_post
             WHERE community_id IN (:communityIds)
               AND deleted_at IS NULL AND state = 'PUBLISHED' AND archived_at IS NULL
               AND (created_at, id) < (:before, :beforeId)
             ORDER BY created_at DESC, id DESC
             LIMIT :size
            """, nativeQuery = true)
    List<PostEntity> findCommunitiesKeysetBefore(@Param("communityIds") Collection<UUID> communityIds,
            @Param("before") Instant before, @Param("beforeId") UUID beforeId, @Param("size") int size);

    /**
     * Recent public posts outside communities and pages, inside a window — candidates for discover.
     *
     * <p>{@code PUBLIC} in the query, not only at the gate, for the reason {@link #findPublicRecentFirstPage}
     * gives. Community posts are excluded because a community post's audience is its container, and discover is
     * not a way into a community; page posts because a page is followed, not discovered, through this surface;
     * reposts because a repost is somebody else's post again. Served by {@code posts_post_public_recent_idx}.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND p.audience = 'PUBLIC'
               AND p.communityId IS NULL
               AND p.eventId IS NULL
               AND p.authorPageId IS NULL
               AND p.kind <> 'REPOST'
               AND p.createdAt < :before
               AND p.createdAt >= :since
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findDiscoverCandidates(@Param("before") Instant before,
                                            @Param("since") Instant since,
                                            Limit limit);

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
               AND p.archivedAt IS NULL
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
     * <p>Plain share/unshare acquire the same owner/original transaction lock before this lookup.
     * Existing historical duplicate rows are not reconstructed or rewritten by these methods.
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

    /** Serialize a single owner's plain repost desired-state writes for this canonical original. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(
                concat('nexora:posts:plain-repost:v1:', CAST(:authorId AS text), ':', CAST(:originalPostId AS text)), 0))
            """, nativeQuery = true)
    Integer lockPlainRepost(@Param("authorId") UUID authorId, @Param("originalPostId") UUID originalPostId);

    /** Same current live owned row lock as generic owner deletion, after the plain-repost lock. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.originalPostId = :originalPostId
               AND p.kind = 'REPOST'
               AND p.deletedAt IS NULL
            """)
    Optional<PostEntity> findRepostByForUpdate(@Param("authorId") UUID authorId,
                                               @Param("originalPostId") UUID originalPostId);

    /** Live originals for a page of shares, so the embedded view costs one query for the page. */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.id IN :ids AND p.deletedAt IS NULL
            """)
    List<PostEntity> findOriginalsByIdIn(@Param("ids") Collection<UUID> ids);

    // ------------------------------------------------------------------ archive

    /**
     * The author's own archived posts, most recently archived first. Keyset on {@code (archived_at, id)}, served by
     * {@code posts_post_author_archived_idx} (V1060). Split into first and next page for the untyped-null reason
     * given on {@link #findAuthorTimelineFirstPage}.
     */
    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.archivedAt IS NOT NULL
             ORDER BY p.archivedAt DESC, p.id DESC
            """)
    List<PostEntity> findAuthorArchivedFirstPage(@Param("authorId") UUID authorId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.authorId = :authorId
               AND p.deletedAt IS NULL
               AND p.archivedAt IS NOT NULL
               AND (p.archivedAt < :archivedAt OR (p.archivedAt = :archivedAt AND p.id < :id))
             ORDER BY p.archivedAt DESC, p.id DESC
            """)
    List<PostEntity> findAuthorArchivedAfter(@Param("authorId") UUID authorId,
                                             @Param("archivedAt") Instant archivedAt,
                                             @Param("id") UUID id,
                                             Limit limit);

    /** The ids among {@code ids} whose body links to a SUSPICIOUS domain. */
    @Query("SELECT p.id FROM PostEntity p WHERE p.id IN :ids AND p.linkSuspicious = true")
    List<UUID> findLinkSuspiciousAmong(@Param("ids") Collection<UUID> ids);
}
