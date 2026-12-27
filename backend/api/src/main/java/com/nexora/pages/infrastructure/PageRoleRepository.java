package com.nexora.pages.infrastructure;

import com.nexora.pages.domain.PageRoleEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface PageRoleRepository extends JpaRepository<PageRoleEntity, PageRoleEntity.Key> {

    @Query("SELECT r FROM PageRoleEntity r WHERE r.pageId = :pageId AND r.userId = :userId")
    Optional<PageRoleEntity> find(@Param("pageId") UUID pageId, @Param("userId") UUID userId);

    /** The roster, oldest first: the founder is the row a reader most wants at the top. */
    @Query("SELECT r FROM PageRoleEntity r WHERE r.pageId = :pageId ORDER BY r.createdAt ASC, r.userId ASC")
    List<PageRoleEntity> findRoster(@Param("pageId") UUID pageId, Limit limit);

    @Query("SELECT COUNT(r) FROM PageRoleEntity r WHERE r.pageId = :pageId AND r.role = 'ADMIN'")
    long countAdmins(@Param("pageId") UUID pageId);

    /**
     * Every page this account holds a role on, newest first.
     *
     * <p>Bounded by the caller. An account with a role on hundreds of pages is a support case rather than a list
     * to render, and an unbounded query here would be the one a creator dashboard runs on every load.
     */
    @Query("SELECT r FROM PageRoleEntity r WHERE r.userId = :userId ORDER BY r.createdAt DESC")
    List<PageRoleEntity> findByUser(@Param("userId") UUID userId, Limit limit);

    /** Stable scalar membership order for the caller's own list; projection rechecks the current edge. */
    @Query("""
            SELECT r.pageId AS pageId, r.createdAt AS createdAt FROM PageRoleEntity r
             WHERE r.userId = :userId
             ORDER BY r.createdAt DESC, r.pageId DESC
            """)
    List<OwnPageEdge> findOwnPageFirst(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT r.pageId AS pageId, r.createdAt AS createdAt FROM PageRoleEntity r
             WHERE r.userId = :userId
               AND (r.createdAt < :before OR (r.createdAt = :before AND r.pageId < :beforePageId))
             ORDER BY r.createdAt DESC, r.pageId DESC
            """)
    List<OwnPageEdge> findOwnPageAfter(@Param("userId") UUID userId, @Param("before") Instant before,
                                       @Param("beforePageId") UUID beforePageId, Limit limit);

    /** The caller's roles across a specific set of pages, in one query. Keeps a discovery page from being N+1. */
    @Query("SELECT r FROM PageRoleEntity r WHERE r.userId = :userId AND r.pageId IN :pageIds")
    List<PageRoleEntity> findRolesIn(@Param("userId") UUID userId,
                                     @Param("pageIds") Collection<UUID> pageIds);

    @Query("SELECT r FROM PageRoleEntity r WHERE r.userId = :userId")
    List<PageRoleEntity> findAllForUser(@Param("userId") UUID userId);
}
