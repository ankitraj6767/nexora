package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.CustomAudienceMemberEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface CustomAudienceMemberRepository
        extends JpaRepository<CustomAudienceMemberEntity, CustomAudienceMemberEntity.Key> {

    @Query("""
            SELECT COUNT(m) > 0 FROM CustomAudienceMemberEntity m
             WHERE m.key.postId = :postId AND m.key.userId = :userId
            """)
    boolean isMember(@Param("postId") UUID postId, @Param("userId") UUID userId);

    /**
     * Which of {@code postIds} include this viewer in their custom audience.
     *
     * <p>The batch form, so a feed page containing several custom-audience posts costs one query rather
     * than one per post.
     */
    @Query("""
            SELECT m.key.postId FROM CustomAudienceMemberEntity m
             WHERE m.key.userId = :userId AND m.key.postId IN :postIds
            """)
    List<UUID> findMembershipsAmong(@Param("userId") UUID userId,
                                    @Param("postIds") Collection<UUID> postIds);

    @Query("SELECT m.key.userId FROM CustomAudienceMemberEntity m WHERE m.key.postId = :postId")
    List<UUID> findMemberIds(@Param("postId") UUID postId);
}
