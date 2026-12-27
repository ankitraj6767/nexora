package com.nexora.communities.infrastructure;

import com.nexora.communities.domain.CommunityEntity;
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
public interface CommunityRepository extends JpaRepository<CommunityEntity, UUID> {

    /**
     * Slug lookup, the addressable form.
     *
     * <p>Includes soft-deleted rows deliberately. The caller decides what a deleted community means — a read
     * returns {@code 404}, and a create must still refuse the slug, because releasing it would let somebody
     * claim the address of a community people already hold links to. Filtering here would make the second case
     * impossible to write correctly.
     */
    @Query("SELECT c FROM CommunityEntity c WHERE c.slug = :slug")
    Optional<CommunityEntity> findBySlug(@Param("slug") String slug);

    @Query("SELECT c FROM CommunityEntity c WHERE c.id = :id AND c.deletedAt IS NULL")
    Optional<CommunityEntity> findActiveById(@Param("id") UUID id);

    /** Batch hydration for list surfaces — an invite list, "my communities". One query. */
    @Query("SELECT c FROM CommunityEntity c WHERE c.id IN :ids AND c.deletedAt IS NULL")
    List<CommunityEntity> findAllActiveByIdIn(@Param("ids") Collection<UUID> ids);

    /** Live current ownership under the row lock, acquired after any membership mutations. */
    @Query(value = "SELECT owner_id FROM communities_community WHERE id=:id AND deleted_at IS NULL FOR NO KEY UPDATE",
            nativeQuery = true)
    Optional<UUID> lockCurrentOwner(@Param("id") UUID communityId);

    /** Scope public/restricted shell or a private shell visible to the active viewer, and prove its active owner. */
    @Query(value = """
            SELECT c.owner_id FROM communities_community c
             WHERE c.id=:id AND c.deleted_at IS NULL
               AND EXISTS (SELECT 1 FROM communities_membership m
                    WHERE m.community_id=c.id AND m.user_id=c.owner_id
                      AND m.status='ACTIVE' AND m.community_role='OWNER')
               AND (c.visibility <> 'PRIVATE' OR EXISTS (SELECT 1 FROM communities_membership v
                    WHERE v.community_id=c.id AND v.user_id=:viewerId AND v.status='ACTIVE'))
            """, nativeQuery = true)
    Optional<UUID> findReportableShellOwner(@Param("id") UUID communityId, @Param("viewerId") UUID viewerId);

    /** Current primary growth standing, locked after the caller's existing mutation rows. */
    @Query(value = """
            SELECT (quarantined_at IS NULL OR
                    (quarantine_expires_at IS NOT NULL AND quarantine_expires_at <= :now))
              FROM communities_community WHERE id=:id AND deleted_at IS NULL FOR NO KEY UPDATE
            """, nativeQuery = true)
    Optional<Boolean> lockGrowthOpen(@Param("id") UUID communityId, @Param("now") Instant now);

    // ------------------------------------------------------------------ discovery
    //
    // Four queries rather than two with `(:cursor IS NULL OR …)` and `(:category IS NULL OR …)`.
    //
    // The combined form sends an untyped null that PostgreSQL refuses to infer a type for, so an endpoint
    // built that way 500s on its first page and works on every page after it. This codebase has been bitten
    // by exactly that three times — PostRepository, ReportRepository and MediaAssetRepository all carry the
    // note — so the pattern is avoided rather than re-tested here.
    //
    // Ordered (member_count DESC, id DESC) to match communities_community_discoverable_idx. The id tiebreak
    // is not cosmetic: member_count is not unique, and a keyset cursor without a unique tiebreak skips or
    // repeats rows across page boundaries whenever two communities have the same size.

    @Query("""
            SELECT c FROM CommunityEntity c
             WHERE c.deletedAt IS NULL AND (c.quarantinedAt IS NULL OR c.quarantineExpiresAt <= :now)
               AND c.visibility IN ('PUBLIC', 'RESTRICTED')
             ORDER BY c.memberCount DESC, c.id DESC
            """)
    List<CommunityEntity> findDiscoverableFirstPage(@Param("now") Instant now, Limit limit);

    @Query("""
            SELECT c FROM CommunityEntity c
             WHERE c.deletedAt IS NULL AND (c.quarantinedAt IS NULL OR c.quarantineExpiresAt <= :now)
               AND c.visibility IN ('PUBLIC', 'RESTRICTED')
               AND (c.memberCount < :afterCount
                    OR (c.memberCount = :afterCount AND c.id < :afterId))
             ORDER BY c.memberCount DESC, c.id DESC
            """)
    List<CommunityEntity> findDiscoverableAfter(@Param("afterCount") int afterCount,
                                                @Param("afterId") UUID afterId,
                                                @Param("now") Instant now,
                                                Limit limit);

    @Query("""
            SELECT c FROM CommunityEntity c
             WHERE c.deletedAt IS NULL AND (c.quarantinedAt IS NULL OR c.quarantineExpiresAt <= :now)
               AND c.visibility IN ('PUBLIC', 'RESTRICTED')
               AND c.category = :category
             ORDER BY c.memberCount DESC, c.id DESC
            """)
    List<CommunityEntity> findByCategoryFirstPage(@Param("category") String category, @Param("now") Instant now, Limit limit);

    @Query("""
            SELECT c FROM CommunityEntity c
             WHERE c.deletedAt IS NULL AND (c.quarantinedAt IS NULL OR c.quarantineExpiresAt <= :now)
               AND c.visibility IN ('PUBLIC', 'RESTRICTED')
               AND c.category = :category
               AND (c.memberCount < :afterCount
                    OR (c.memberCount = :afterCount AND c.id < :afterId))
             ORDER BY c.memberCount DESC, c.id DESC
            """)
    List<CommunityEntity> findByCategoryAfter(@Param("category") String category,
                                              @Param("afterCount") int afterCount,
                                              @Param("afterId") UUID afterId,
                                              @Param("now") Instant now,
                                              Limit limit);

    /**
     * Dispatches on the two optional inputs so callers do not repeat the branch.
     *
     * @param category    null browses every category
     * @param afterCount  null starts at the top; otherwise the last row's member count
     * @param afterId     the last row's id, required whenever {@code afterCount} is given
     */
    default List<CommunityEntity> findDiscoverable(String category, Integer afterCount, UUID afterId,
                                                   Instant now, Limit limit) {
        boolean firstPage = afterCount == null || afterId == null;
        if (category == null) {
            return firstPage
                    ? findDiscoverableFirstPage(now, limit)
                    : findDiscoverableAfter(afterCount, afterId, now, limit);
        }
        return firstPage
                ? findByCategoryFirstPage(category, now, limit)
                : findByCategoryAfter(category, afterCount, afterId, now, limit);
    }

    /**
     * Full-text search over name and description.
     *
     * <p>Native because it uses the {@code search_vector} generated column and {@code ts_rank}, neither of which
     * JPQL can express. The column is maintained by PostgreSQL, so there is no index-refresh path to forget and
     * a renamed community is findable under its new name on the very next query.
     *
     * <h2>The index is a candidate set, not an authorization decision</h2>
     * {@code communities_community_search_idx} excludes {@code PRIVATE} at index time, which is what stops a
     * private community being discovered by guessing words in its description. Everything else — quarantine, the
     * viewer's bans, the viewer's blocks — is applied by the gate after this returns. Same ordering the
     * {@code search} module uses for people and posts, and it is what makes a visibility change take effect with
     * no re-index.
     *
     * <p>{@code websearch_to_tsquery} rather than {@code plainto_tsquery}: it tolerates the quotes and minus
     * signs people actually type instead of raising a syntax error on them.
     */
    @Query(value = """
            SELECT c.* FROM communities_community c
             WHERE c.deleted_at IS NULL
               AND (c.quarantined_at IS NULL OR c.quarantine_expires_at <= :now)
               AND c.visibility <> 'PRIVATE'
               AND c.search_vector @@ websearch_to_tsquery('simple', :query)
             ORDER BY ts_rank(c.search_vector, websearch_to_tsquery('simple', :query)) DESC,
                      c.member_count DESC, c.id DESC
             LIMIT :size
            """, nativeQuery = true)
    List<CommunityEntity> search(@Param("query") String query, @Param("now") Instant now, @Param("size") int size);

    /**
     * Prefix match on the slug, for a name that is nearly right.
     *
     * <p>Uses {@code communities_community_slug_trgm_idx}. Kept separate from {@link #search} rather than
     * {@code OR}-ed into it: a trigram predicate and a tsvector predicate cannot both use their index in one
     * query, so the planner picks one and sequentially scans for the other.
     */
    @Query(value = """
            SELECT c.* FROM communities_community c
             WHERE c.deleted_at IS NULL
               AND (c.quarantined_at IS NULL OR c.quarantine_expires_at <= :now)
               AND c.visibility <> 'PRIVATE'
               AND c.slug LIKE :prefix || '%'
             ORDER BY c.member_count DESC, c.id DESC
             LIMIT :size
            """, nativeQuery = true)
    List<CommunityEntity> findBySlugPrefix(@Param("prefix") String prefix, @Param("now") Instant now, @Param("size") int size);

    /** Current public, unquarantined, joinable suggestions among the caller's bounded candidate page. */
    @Query("""
            SELECT c.id FROM CommunityEntity c
             WHERE c.id IN :ids AND c.deletedAt IS NULL AND c.visibility = 'PUBLIC'
               AND (c.quarantinedAt IS NULL OR c.quarantineExpiresAt <= :now)
               AND NOT EXISTS (SELECT m.communityId FROM MembershipEntity m WHERE m.communityId = c.id
                        AND m.userId = :viewerId AND m.status = 'ACTIVE')
               AND NOT EXISTS (SELECT b.communityId FROM BanEntity b WHERE b.communityId = c.id
                        AND b.userId = :viewerId AND (b.expiresAt IS NULL OR b.expiresAt > :now))
            """)
    List<UUID> recommendableAmong(@Param("viewerId") UUID viewerId, @Param("ids") Collection<UUID> ids,
                                  @Param("now") Instant now);

    // ------------------------------------------------------------------ ownership

    @Query("SELECT c FROM CommunityEntity c WHERE c.ownerId = :ownerId AND c.deletedAt IS NULL")
    List<CommunityEntity> findOwnedBy(@Param("ownerId") UUID ownerId);

    /**
     * How many live communities this account owns.
     *
     * <p>Backs the per-account ceiling, which matters more than it looks: creating communities is how a spammer
     * manufactures a plausible surface to invite people into, and a rate limit alone only slows that down
     * rather than bounding the total.
     */
    @Query("SELECT COUNT(c) FROM CommunityEntity c WHERE c.ownerId = :ownerId AND c.deletedAt IS NULL")
    long countOwnedBy(@Param("ownerId") UUID ownerId);

    /** Serialize the existing creation cap for one owner, including when the owner has no rows yet. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:communities:create-owner:v1:', CAST(:ownerId AS text)), 0))
            """, nativeQuery = true)
    Integer lockCreationOwner(@Param("ownerId") UUID ownerId);

    /**
     * Adjusts the member counter in SQL rather than through the entity.
     *
     * <p>The join and leave paths are the only concurrent writers to this column, and a read-modify-write
     * through the entity loses an increment whenever two people join in the same instant. That is the classic
     * lost update, and it shows up as a member count drifting quietly below the roster — a number nobody
     * disbelieves until it is far wrong.
     *
     * <p>{@code GREATEST(0, …)} rather than letting {@code communities_community_counters_non_negative} fire: a
     * negative value would abort the transaction, and on the leave path that means somebody cannot leave a
     * community because its counter is already wrong. Drift is a reconciliation problem; trapping a member
     * inside a community is a product failure.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE communities_community
               SET member_count = GREATEST(0, member_count + :delta)
             WHERE id = :communityId
            """, nativeQuery = true)
    int adjustMemberCount(@Param("communityId") UUID communityId, @Param("delta") int delta);

    /**
     * Moves the post counter.
     *
     * <p>{@code GREATEST(0, ...)} for the same reason as the member counter above:
     * {@code communities_community_counters_non_negative} would refuse a negative value and abort the
     * transaction, so a counter that has drifted below the truth would stop somebody deleting their own post.
     * A clamped counter is wrong by a small amount; a failed delete is wrong in a way the user cannot work
     * around.
     *
     * <p>Native rather than a JPQL update so the read-modify-write happens in the database. Two members posting
     * into the same community in the same instant is the ordinary case, and loading the entity to increment it
     * would make that a lost update.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE communities_community
               SET post_count = GREATEST(0, post_count + :delta)
             WHERE id = :communityId
            """, nativeQuery = true)
    int adjustPostCount(@Param("communityId") UUID communityId, @Param("delta") int delta);

    /**
     * Recomputes the member counter from the roster.
     *
     * <p>Exists for the erasure path, and the difference from {@link #adjustMemberCount} is the whole point.
     * {@link com.nexora.platform.account.AccountErasure} requires every participant to be safely re-runnable and says
     * explicitly that a participant must not decrement a counter — the saga re-runs from the beginning after a
     * crash, so a decrement would be applied twice and the count would fall below the roster.
     *
     * <p>Setting from the source count is idempotent by construction: running it ten times produces the same
     * number as running it once. Same reasoning as {@code FeedEngagementHandler}, which SETs reaction and comment
     * counts rather than incrementing them.
     *
     * <p>Not used on the ordinary join and leave paths. There it would be a second full count on every membership
     * change, which is exactly the scan the maintained counter exists to avoid.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            UPDATE communities_community c
               SET member_count = (
                   SELECT COUNT(*) FROM communities_membership m
                    WHERE m.community_id = c.id AND m.status = 'ACTIVE')
             WHERE c.id = :communityId
            """, nativeQuery = true)
    int recountMembers(@Param("communityId") UUID communityId);
}
