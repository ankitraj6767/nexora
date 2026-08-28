package com.nexora.identity.infrastructure;

import com.nexora.identity.domain.UserEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface UserRepository extends JpaRepository<UserEntity, UUID> {

    Optional<UserEntity> findByHandle(String handle);

    /**
     * Confusable-skeleton lookup.
     *
     * <p>Used at registration to reject a handle that <em>looks</em> like an existing one, even though
     * the two are byte-different ({@code THREAT_MODEL.md} T-30).
     */
    Optional<UserEntity> findByHandleNormalized(String handleNormalized);

    boolean existsByHandle(String handle);

    boolean existsByHandleNormalized(String handleNormalized);

    /**
     * Batch load for list hydration.
     *
     * <p>Every list surface — a feed page, a followers list, a comment thread — resolves its authors
     * with one call to this rather than a lookup per row. That is the difference between 6 queries per
     * feed page and 60, and it is asserted by {@code QueryCountAssertion} in the integration tests.
     */
    @Query("SELECT u FROM UserEntity u WHERE u.id IN :ids")
    List<UserEntity> findAllByIdIn(@Param("ids") java.util.Collection<UUID> ids);

    /**
     * Handle prefix search for autocomplete.
     *
     * <p>Only {@code ACTIVE} accounts. A suspended, deactivated or deleted account must not surface in
     * a picker — the account-state gate is the third step of the visibility algorithm, and applying it
     * in the query keeps it from being forgotten at the call site.
     */
    @Query("""
            SELECT u FROM UserEntity u
             WHERE u.state = com.nexora.platform.security.NexoraPrincipal$AccountState.ACTIVE
               AND (LOWER(u.handle) LIKE LOWER(CONCAT(:prefix, '%'))
                    OR LOWER(u.displayName) LIKE LOWER(CONCAT('%', :prefix, '%')))
             ORDER BY LENGTH(u.handle) ASC, u.handle ASC
            """)
    List<UserEntity> searchByPrefix(@Param("prefix") String prefix,
                                    org.springframework.data.domain.Limit limit);

    /**
     * Unverified accounts with no content, for the reaper.
     *
     * <p>30-day retention: an abandoned unverified signup is not an account, and keeping it forever
     * holds a contact address hostage.
     */
    @Query("""
            SELECT u FROM UserEntity u
             WHERE u.state = com.nexora.platform.security.NexoraPrincipal$AccountState.PENDING_VERIFICATION
               AND u.createdAt < :before
            """)
    List<UserEntity> findAbandonedUnverified(@Param("before") java.time.Instant before,
                                             org.springframework.data.domain.Limit limit);

    /**
     * A keyset page over every account, ordered by id.
     *
     * <p>For background reconciliation loops only — see {@code AccountDirectory#pageByIdAfter}. Deliberately
     * unfiltered by state: a caller walking the table to keep an index in step needs to see a suspended
     * account so it can <em>remove</em> it, and a query that hid one would leave it in the index forever.
     * Filtering is therefore the caller's decision, made per use.
     */
    @Query("""
            SELECT u FROM UserEntity u
             WHERE (:afterId IS NULL OR u.id > :afterId)
             ORDER BY u.id
            """)
    List<UserEntity> pageByIdAfter(@Param("afterId") UUID afterId,
                                   org.springframework.data.domain.Limit limit);
}
