package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.PostMediaEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface PostMediaRepository
        extends JpaRepository<PostMediaEntity, PostMediaEntity.Key> {

    @Query("SELECT m FROM PostMediaEntity m WHERE m.postId = :postId ORDER BY m.sortOrder")
    List<PostMediaEntity> findByPostIdOrdered(@Param("postId") UUID postId);

    /**
     * Media links for a whole page of posts, in one query.
     *
     * <p>Ordered by post then sort order so the caller's grouping preserves gallery order without a second
     * sort. Without this method, rendering a 20-post feed of galleries is 20 queries before a single asset has
     * been resolved.
     */
    @Query("""
            SELECT m FROM PostMediaEntity m
            WHERE m.postId IN :postIds
            ORDER BY m.postId, m.sortOrder
            """)
    List<PostMediaEntity> findByPostIdIn(@Param("postIds") Collection<UUID> postIds);

    @Modifying
    @Query("DELETE FROM PostMediaEntity m WHERE m.postId = :postId")
    int deleteByPostId(@Param("postId") UUID postId);
}
