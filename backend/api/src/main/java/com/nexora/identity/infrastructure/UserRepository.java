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

    /**
     * The account row, locked for the rest of the transaction. A handle change reads the cooldown and then writes
     * the history row the cooldown is computed from; without the lock two concurrent changes both pass it.
     */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT u FROM UserEntity u WHERE u.id = :id")
    Optional<UserEntity> findByIdForUpdate(@Param("id") UUID id);

    /** Account security lifecycle lock; return the actual scalar state, not a cached managed entity. */
    @Query(value = "SELECT state FROM identity_user WHERE id = :id FOR UPDATE", nativeQuery = true)
    Optional<String> lockStateForSecurityChange(@Param("id") UUID id);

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
     * {@code ACTIVE} accounts whose handle starts with a prefix — handle only, no display-name match.
     *
     * <p>Search's degraded autocomplete path, used when the {@code search_document} query fails. Handles are stored
     * lower-case, so the column is compared bare (no {@code LOWER()}), which keeps
     * {@code identity_user_handle_trgm_idx} usable for the {@code LIKE}. The caller escapes {@code %}, {@code _}
     * and {@code \} and appends the trailing wildcard.
     */
    @Query("""
            SELECT u FROM UserEntity u
             WHERE u.state = com.nexora.platform.security.NexoraPrincipal$AccountState.ACTIVE
               AND u.handle LIKE :pattern ESCAPE '\\'
             ORDER BY LENGTH(u.handle) ASC, u.handle ASC
            """)
    List<UserEntity> findActiveByHandleLike(@Param("pattern") String pattern,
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

    // ------------------------------------------------------------------ staff lookup
    //
    // Separate from searchByPrefix, and it must stay separate. That one hard-codes
    // `state = ACTIVE`, which is right for a mention picker and wrong for every administrative
    // use: the accounts a support agent needs to find are disproportionately the suspended,
    // banned and deactivated ones. Reusing it would make exactly the accounts under
    // investigation the ones that cannot be looked up.
    //
    // Ordered by id DESC — ids are UUIDv7, so that is newest-registration-first — rather than by
    // match quality. An administrator searching a handle fragment is usually looking for a recent
    // signup, and relevance ordering would bury a five-minute-old spam account behind a
    // five-year-old legitimate one with a similar name.

    /**
     * Administrative account search, first page.
     *
     * <p>Matches a handle prefix, a handle substring or a display-name substring. Substring rather
     * than prefix-only because an administrator is often working from a partial report ("something
     * with 'crypto' in the name") rather than from a handle they can type the start of.
     *
     * @param state when non-null, restricts to that account state
     */
    @Query("""
            SELECT u FROM UserEntity u
             WHERE (LOWER(u.handle) LIKE LOWER(CONCAT('%', :term, '%'))
                    OR LOWER(u.displayName) LIKE LOWER(CONCAT('%', :term, '%')))
               AND (:state IS NULL OR u.state = :state)
             ORDER BY u.id DESC
            """)
    List<UserEntity> adminSearchFirstPage(
            @Param("term") String term,
            @Param("state") com.nexora.platform.security.NexoraPrincipal.AccountState state,
            org.springframework.data.domain.Limit limit);

    /**
     * Administrative account search, subsequent pages.
     *
     * <p>Split from the first page rather than expressed as {@code (:beforeId IS NULL OR u.id <
     * :beforeId)}. That combined form sends an untyped null which PostgreSQL refuses, so the
     * endpoint 500s on its first request and works on every one after — a failure shape this
     * codebase has now hit five times ({@code NotificationRepository}, {@code MessageRepository},
     * {@code MediaAssetRepository}, {@code ReportRepository}, and the timeline first page). The
     * note is repeated here rather than referenced because the next person writing a cursor query
     * will be reading this file, not that one.
     *
     * <p>{@code state} keeps the {@code IS NULL} form deliberately: it is a typed enum parameter,
     * not the untyped null the split exists to avoid.
     */
    @Query("""
            SELECT u FROM UserEntity u
             WHERE (LOWER(u.handle) LIKE LOWER(CONCAT('%', :term, '%'))
                    OR LOWER(u.displayName) LIKE LOWER(CONCAT('%', :term, '%')))
               AND (:state IS NULL OR u.state = :state)
               AND u.id < :beforeId
             ORDER BY u.id DESC
            """)
    List<UserEntity> adminSearchBefore(
            @Param("term") String term,
            @Param("state") com.nexora.platform.security.NexoraPrincipal.AccountState state,
            @Param("beforeId") UUID beforeId,
            org.springframework.data.domain.Limit limit);

    /** Dispatches to the right query, so no call site has to remember the split above. */
    default List<UserEntity> adminSearch(
            String term,
            com.nexora.platform.security.NexoraPrincipal.AccountState state,
            UUID beforeId,
            org.springframework.data.domain.Limit limit) {
        return beforeId == null
                ? adminSearchFirstPage(term, state, limit)
                : adminSearchBefore(term, state, beforeId, limit);
    }

    /** Accounts holding a privileged grant, resolved in one query for the staff roster. */
    @Query("""
            SELECT u FROM UserEntity u
             WHERE u.id IN (
                   SELECT r.userId FROM UserRoleEntity r
                    WHERE r.role <> com.nexora.platform.security.Role.USER)
             ORDER BY u.handle ASC
            """)
    List<UserEntity> findStaffAccounts();

    /** Per-state totals for the operations dashboard. Aggregated in SQL; no row leaves the database. */
    @Query("SELECT u.state, COUNT(u) FROM UserEntity u GROUP BY u.state")
    List<Object[]> countByState();

    /** Registrations since an instant, for the dashboard's new-accounts figure. */
    @Query("SELECT COUNT(u) FROM UserEntity u WHERE u.createdAt >= :since")
    long countRegisteredSince(@Param("since") java.time.Instant since);

    /**
     * Accounts active since an instant.
     *
     * <p>This is the DAU/WAU/MAU numerator, and it is worth being precise about what it counts:
     * {@code last_active_at} is touched by {@code UserEntity.touchActivity} on an authenticated
     * request, so it means "made a request", not "engaged". A dashboard must label it that way —
     * calling it active users invites comparison with a figure computed differently elsewhere.
     */
    @Query("SELECT COUNT(u) FROM UserEntity u WHERE u.lastActiveAt >= :since")
    long countActiveSince(@Param("since") java.time.Instant since);
}
