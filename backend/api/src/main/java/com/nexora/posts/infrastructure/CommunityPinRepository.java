package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.CommunityPinEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * {@code posts_community_pin}.
 *
 * <p>Every read joins the post and keeps only live, published, unarchived ones. A pin on a deleted post
 * neither renders nor counts toward the cap. Archiving releases that post's association under the post row
 * lock; restoring an old archived post retires any legacy hidden association rather than reviving a pin.
 */
@Repository
public interface CommunityPinRepository extends JpaRepository<CommunityPinEntity, CommunityPinEntity.Key> {

    @Query("""
            SELECT pin FROM CommunityPinEntity pin
             WHERE pin.communityId = :communityId AND pin.postId = :postId
            """)
    Optional<CommunityPinEntity> find(@Param("communityId") UUID communityId, @Param("postId") UUID postId);

    /** Pinned posts that still render, most recently pinned first. */
    @Query("""
            SELECT pin.postId FROM CommunityPinEntity pin, PostEntity post
             WHERE pin.communityId = :communityId
               AND post.id = pin.postId
               AND post.deletedAt IS NULL
               AND post.archivedAt IS NULL
               AND post.state = 'PUBLISHED'
             ORDER BY pin.pinnedAt DESC, pin.postId DESC
            """)
    List<UUID> findLivePinnedPostIds(@Param("communityId") UUID communityId);

    /** The count the cap is enforced against — live pins only, same predicate as the list. */
    @Query("""
            SELECT COUNT(pin) FROM CommunityPinEntity pin, PostEntity post
             WHERE pin.communityId = :communityId
               AND post.id = pin.postId
               AND post.deletedAt IS NULL
               AND post.archivedAt IS NULL
               AND post.state = 'PUBLISHED'
            """)
    long countLive(@Param("communityId") UUID communityId);
}
