package com.nexora.communities.infrastructure;

import com.nexora.communities.domain.RuleEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface RuleRepository extends JpaRepository<RuleEntity, UUID> {

    /**
     * A community's rules in display order.
     *
     * <p>Not paged. A community's rules are capped at {@link RuleEntity#MAX_PER_COMMUNITY}, and they are read as
     * a set — paginating a list of terms somebody is agreeing to would mean people agreeing to page one.
     */
    @Query("""
            SELECT r FROM RuleEntity r
             WHERE r.communityId = :communityId
             ORDER BY r.sortOrder ASC, r.createdAt ASC
            """)
    List<RuleEntity> findForCommunity(@Param("communityId") UUID communityId);

    /**
     * Loads one rule while proving it belongs to the community in the path.
     *
     * <p>The community id is part of the query rather than checked afterwards. Without it, a moderator of
     * community A could edit a rule of community B by passing B's rule id to A's endpoint — the permission check
     * would pass, because they really are a moderator, just not of the community that owns the row. This is the
     * shape of a large fraction of real authorization bugs, and the fix is to make the scope part of the lookup.
     */
    @Query("SELECT r FROM RuleEntity r WHERE r.id = :ruleId AND r.communityId = :communityId")
    Optional<RuleEntity> findInCommunity(@Param("communityId") UUID communityId,
                                         @Param("ruleId") UUID ruleId);

    @Query("SELECT COUNT(r) FROM RuleEntity r WHERE r.communityId = :communityId")
    long countForCommunity(@Param("communityId") UUID communityId);

    /**
     * The highest sort order in use, or null when there are no rules.
     *
     * <p>Used to append a new rule at the end. {@code COALESCE} is deliberately not applied here: a null return
     * means "no rules yet", and folding that to zero would make the first rule and a rule at position zero
     * indistinguishable.
     */
    @Query("SELECT MAX(r.sortOrder) FROM RuleEntity r WHERE r.communityId = :communityId")
    Short findMaxSortOrder(@Param("communityId") UUID communityId);

    /** Read after the live community lock, retaining the lifetime mark when the highest rule is removed. */
    @Query(value = "SELECT rule_number_high_water FROM communities_community WHERE id=:communityId",
            nativeQuery = true)
    Integer currentHighWater(@Param("communityId") UUID communityId);

    @Modifying
    @Query(value = """
            UPDATE communities_community SET rule_number_high_water=:next
             WHERE id=:communityId AND deleted_at IS NULL AND rule_number_high_water < :next
            """, nativeQuery = true)
    int advanceHighWater(@Param("communityId") UUID communityId, @Param("next") int next);
}
