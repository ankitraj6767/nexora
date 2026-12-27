package com.nexora.pages.infrastructure;

import com.nexora.pages.domain.PageEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Pages, by slug, owner and discovery order.
 *
 * <p>The discovery and search queries filter on {@code state = 'PUBLISHED'} inside the statement rather than
 * leaving it to the caller. {@code pages_page_published_idx} and {@code pages_page_search_idx} are both partial
 * on that predicate, so a caller-side filter would not only risk exposing a draft — it would stop the query using
 * its index.
 */
@Repository
public interface PageRepository extends JpaRepository<PageEntity, UUID> {

    /** By id, including drafts and deleted. The gate decides; this does not pre-filter. */
    @Query("SELECT p FROM PageEntity p WHERE p.id = :id")
    Optional<PageEntity> findAnyById(@Param("id") UUID id);

    /** Scoped page row lock before an admin's entity read. A caller without the role cannot lock the page;
     * the service separately applies the ordinary authority gate to preserve its 404/403 distinction.
     */
    @Query(value = """
            SELECT p.id FROM pages_page p
             WHERE p.id = :id AND p.deleted_at IS NULL
               AND EXISTS (SELECT 1 FROM pages_role r
                            WHERE r.page_id = p.id AND r.user_id = :actorId AND r.role = 'ADMIN')
               FOR UPDATE OF p
            """, nativeQuery = true)
    List<UUID> lockAdminPage(@Param("id") UUID id, @Param("actorId") UUID actorId);

    /** Staff badge decisions and revocation share the page lock, including historical deleted pages as before. */
    @Query(value = "SELECT id FROM pages_page WHERE id = :id FOR UPDATE", nativeQuery = true)
    List<UUID> lockAnyPage(@Param("id") UUID id);


    /** Includes soft-deleted rows, because a deleted page keeps its slug and must not lose a creation race. */
    @Query("SELECT p FROM PageEntity p WHERE p.slug = :slug")
    Optional<PageEntity> findBySlug(@Param("slug") String slug);

    @Query("SELECT p FROM PageEntity p WHERE p.id IN :ids AND p.deletedAt IS NULL")
    List<PageEntity> findAllLiveByIdIn(@Param("ids") Collection<UUID> ids);

    @Query("SELECT COUNT(p) FROM PageEntity p WHERE p.ownerUserId = :ownerId AND p.deletedAt IS NULL")
    long countOwnedBy(@Param("ownerId") UUID ownerId);

    /** Serialize the existing creation cap for one owner, including when the owner has no pages yet. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:pages:create-owner:v1:', CAST(:ownerId AS text)), 0))
            """, nativeQuery = true)
    Integer lockCreationOwner(@Param("ownerId") UUID ownerId);

    @Query("SELECT p FROM PageEntity p WHERE p.ownerUserId = :ownerId AND p.deletedAt IS NULL")
    List<PageEntity> findOwnedBy(@Param("ownerId") UUID ownerId);

    // ------------------------------------------------------------------ discovery
    //
    // Ordered by follower count, matching pages_page_published_idx (category, follower_count DESC). Size is the
    // signal a newcomer can use; a recency ordering would put every page created this morning ahead of every
    // established one. Same reasoning as CommunityService.discover, and the same cost — it entrenches the
    // biggest, which is a ranking problem for `recommendations` rather than something to fix by shuffling here.

    @Query("""
            SELECT p FROM PageEntity p
             WHERE p.state = 'PUBLISHED' AND p.deletedAt IS NULL
             ORDER BY p.followerCount DESC, p.id DESC
            """)
    List<PageEntity> findDiscoverableFirstPage(Limit limit);

    @Query("""
            SELECT p FROM PageEntity p
             WHERE p.state = 'PUBLISHED' AND p.deletedAt IS NULL
               AND (p.followerCount < :afterCount
                    OR (p.followerCount = :afterCount AND p.id < :afterId))
             ORDER BY p.followerCount DESC, p.id DESC
            """)
    List<PageEntity> findDiscoverableAfter(@Param("afterCount") int afterCount,
                                           @Param("afterId") UUID afterId,
                                           Limit limit);

    @Query("""
            SELECT p FROM PageEntity p
             WHERE p.state = 'PUBLISHED' AND p.deletedAt IS NULL AND p.category = :category
             ORDER BY p.followerCount DESC, p.id DESC
            """)
    List<PageEntity> findDiscoverableInCategoryFirstPage(@Param("category") String category, Limit limit);

    @Query("""
            SELECT p FROM PageEntity p
             WHERE p.state = 'PUBLISHED' AND p.deletedAt IS NULL AND p.category = :category
               AND (p.followerCount < :afterCount
                    OR (p.followerCount = :afterCount AND p.id < :afterId))
             ORDER BY p.followerCount DESC, p.id DESC
            """)
    List<PageEntity> findDiscoverableInCategoryAfter(@Param("category") String category,
                                                     @Param("afterCount") int afterCount,
                                                     @Param("afterId") UUID afterId,
                                                     Limit limit);

    /** Four statements, one dispatcher. No {@code (:x IS NULL OR …)} — see the class comment on the pattern. */
    default List<PageEntity> findDiscoverable(String category, Integer afterCount, UUID afterId,
                                              Limit limit) {
        boolean paged = afterCount != null && afterId != null;
        if (category == null) {
            return paged ? findDiscoverableAfter(afterCount, afterId, limit)
                    : findDiscoverableFirstPage(limit);
        }
        return paged ? findDiscoverableInCategoryAfter(category, afterCount, afterId, limit)
                : findDiscoverableInCategoryFirstPage(category, limit);
    }

    /**
     * Full-text search over name and description, published pages only.
     *
     * <p>Native because {@code search_vector} is a generated {@code tsvector} column and JPQL has no
     * representation for one. {@code plainto_tsquery} rather than {@code to_tsquery}: the latter treats the
     * user's input as query syntax, so a search for "a & b" would be a syntax error rather than a search.
     */
    @Query(value = """
            SELECT * FROM pages_page
             WHERE state = 'PUBLISHED' AND deleted_at IS NULL
               AND search_vector @@ plainto_tsquery('simple', :query)
             ORDER BY ts_rank(search_vector, plainto_tsquery('simple', :query)) DESC,
                      follower_count DESC
             LIMIT :max
            """, nativeQuery = true)
    List<PageEntity> search(@Param("query") String query, @Param("max") int max);

    /** Slug-prefix pass, merged with the full-text hits in memory. Uses the trigram index. */
    @Query(value = """
            SELECT * FROM pages_page
             WHERE state = 'PUBLISHED' AND deleted_at IS NULL AND slug LIKE :prefix || '%'
             ORDER BY follower_count DESC
             LIMIT :max
            """, nativeQuery = true)
    List<PageEntity> findBySlugPrefix(@Param("prefix") String prefix, @Param("max") int max);

    /**
     * Recomputes the follower count from {@code pages_follower}.
     *
     * <p>SET from source rather than adjusted, so it is idempotent for the erasure participant.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE pages_page
               SET follower_count = (SELECT COUNT(*) FROM pages_follower f WHERE f.page_id = :pageId)
             WHERE id = :pageId
            """, nativeQuery = true)
    void recountFollowers(@Param("pageId") UUID pageId);

    /** Follow must still target a live published page when the counter row is updated. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE pages_page
               SET follower_count = GREATEST(0, follower_count + 1)
             WHERE id = :pageId AND deleted_at IS NULL AND state = 'PUBLISHED'
            """, nativeQuery = true)
    int incrementPublishedFollowerCount(@Param("pageId") UUID pageId);

    /** Serialize a recount before its own statement snapshot, without conflicting with follower FK key shares. */
    @Query(value = "SELECT id FROM pages_page WHERE id = :id FOR NO KEY UPDATE", nativeQuery = true)
    List<UUID> lockFollowerCountPage(@Param("id") UUID id);

    /**
     * Adjusts the follower count by a delta.
     *
     * <p>A targeted increment for the request path, so two concurrent follows cannot both read {@code n} and
     * both write {@code n+1}. The recount above is for the erasure path, which must be idempotent; this is for
     * the hot path, which must be correct under concurrency. Both exist on purpose.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE pages_page
               SET follower_count = GREATEST(0, follower_count + :delta)
             WHERE id = :pageId
            """, nativeQuery = true)
    void adjustFollowerCount(@Param("pageId") UUID pageId, @Param("delta") int delta);
}
