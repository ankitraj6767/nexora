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
}
