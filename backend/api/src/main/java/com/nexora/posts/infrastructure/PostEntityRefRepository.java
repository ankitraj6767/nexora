package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.PostEntityRef;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface PostEntityRefRepository extends JpaRepository<PostEntityRef, UUID> {

    @Query("SELECT e FROM PostEntityRef e WHERE e.postId = :postId ORDER BY e.offsetStart")
    List<PostEntityRef> findByPostId(@Param("postId") UUID postId);

    /** Batch form for a page of posts. One query, then grouped in memory by post id. */
    @Query("SELECT e FROM PostEntityRef e WHERE e.postId IN :postIds ORDER BY e.postId, e.offsetStart")
    List<PostEntityRef> findByPostIdIn(@Param("postIds") Collection<UUID> postIds);

    /**
     * Replaces a post's entities.
     *
     * <p>Delete-then-insert rather than a diff. An edit can move every offset, so computing a minimal
     * change set would be more code and more ways to leave a stale offset pointing into the middle of a
     * word.
     */
    @Modifying
    @Query("DELETE FROM PostEntityRef e WHERE e.postId = :postId")
    int deleteByPostId(@Param("postId") UUID postId);

    /**
     * Distinct authors per hashtag, over public posts created inside a window.
     *
     * <p>The source of the trending list. Four properties of this query are load-bearing and none of them is
     * incidental:
     *
     * <ul>
     *   <li><b>{@code COUNT(DISTINCT p.author_id)}</b>, not {@code COUNT(*)}. One account posting a tag two hundred
     *       times contributes one, which is what makes gaming the trending list cost accounts rather than effort.</li>
     *   <li><b>{@code p.audience = 'PUBLIC'}</b>. A trending list is a public surface, so counting followers-only
     *       posts would let a closed group push a term onto it — and would make the number reflect activity nobody
     *       reading the list can see.</li>
     *   <li><b>{@code p.community_id IS NULL}</b>. A community post is gated by its container, so a private
     *       community's activity must not reach a global list even when the post's own audience says {@code PUBLIC}.
     *       This is the same composition rule {@code VisibilityEvaluator}'s container stage enforces, applied here
     *       because an aggregate has no viewer to evaluate it for.</li>
     *   <li><b>{@code h.blocked = false}</b>. A tag T&amp;S has blocked must never trend. Joined rather than
     *       filtered afterwards, so a blocked tag cannot occupy a slot in the candidate limit and then be dropped —
     *       which would silently shorten the list.</li>
     * </ul>
     *
     * <p>Native because it spans three tables this entity graph deliberately does not associate — a JPA relationship
     * from an entity span to a post would be a lazy proxy on a hot read path — and because {@code COUNT(DISTINCT …)}
     * with a {@code LIMIT} on a grouped result is clearer in SQL than in JPQL.
     *
     * @return rows of {@code (hashtag, distinctAuthors)}, most-used first
     */
    @Query(value = """
            SELECT e.hashtag, COUNT(DISTINCT p.author_id) AS authors
              FROM posts_entity e
              JOIN posts_post p ON p.id = e.post_id
              JOIN posts_hashtag h ON h.tag = e.hashtag
             WHERE e.kind = 'HASHTAG'
               AND e.hashtag IS NOT NULL
               AND h.blocked = false
               AND p.deleted_at IS NULL
               AND p.archived_at IS NULL
               AND p.state = 'PUBLISHED'
               AND p.audience = 'PUBLIC'
               AND p.community_id IS NULL
               AND p.event_id IS NULL
               AND p.created_at >= :from
               AND p.created_at < :to
             GROUP BY e.hashtag
             ORDER BY authors DESC
             LIMIT :max
            """, nativeQuery = true)
    List<Object[]> countHashtagAuthors(@Param("from") java.time.Instant from,
                                       @Param("to") java.time.Instant to,
                                       @Param("max") int max);

    /**
     * {@link #countHashtagAuthors}, excluding a set of posts — the ones under an active reach limit.
     *
     * <p>A separate query rather than an optional clause, for the untyped-parameter reason the timeline queries
     * give: an empty collection bound into {@code NOT IN} is refused, and a nullable one cannot be typed. The
     * caller uses this form only when the set is non-empty.
     */
    @Query(value = """
            SELECT e.hashtag, COUNT(DISTINCT p.author_id) AS authors
              FROM posts_entity e
              JOIN posts_post p ON p.id = e.post_id
              JOIN posts_hashtag h ON h.tag = e.hashtag
             WHERE e.kind = 'HASHTAG'
               AND e.hashtag IS NOT NULL
               AND h.blocked = false
               AND p.deleted_at IS NULL
               AND p.archived_at IS NULL
               AND p.state = 'PUBLISHED'
               AND p.audience = 'PUBLIC'
               AND p.community_id IS NULL
               AND p.event_id IS NULL
               AND p.created_at >= :from
               AND p.created_at < :to
               AND p.id NOT IN (:excluded)
             GROUP BY e.hashtag
             ORDER BY authors DESC
             LIMIT :max
            """, nativeQuery = true)
    List<Object[]> countHashtagAuthorsExcluding(@Param("from") java.time.Instant from,
                                                @Param("to") java.time.Instant to,
                                                @Param("max") int max,
                                                @Param("excluded") Collection<UUID> excluded);
}
