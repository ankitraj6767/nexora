package com.nexora.socialgraph.infrastructure;

import com.nexora.socialgraph.domain.FriendRequestEntity;
import com.nexora.socialgraph.domain.FriendRequestEntity.State;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Friend-request reads and writes.
 *
 * <p>{@link State} arrives as a bound parameter rather than being written into the JPQL as a
 * fully-qualified constant. A nested enum inside a query string has to be spelled with the binary
 * {@code Outer$Inner} name, which is a detail of how the JVM names inner classes rather than anything JPQL
 * promises, and it fails at bean-creation time — not compile time — if the provider spells it differently.
 * A parameter is checked by the compiler at every call site.
 */
@Repository
public interface FriendRequestRepository extends JpaRepository<FriendRequestEntity, UUID> {

    /**
     * The live request from one account to another, if any.
     *
     * <p>Callers pass {@link State#PENDING}. Terminal rows accumulate for the cooldown check, so a lookup
     * that ignored state would return an arbitrary historical row and could make a declined request look
     * live.
     */
    Optional<FriendRequestEntity> findByRequesterIdAndAddresseeIdAndState(
            UUID requesterId, UUID addresseeId, State state);

    default Optional<FriendRequestEntity> findPending(UUID requesterId, UUID addresseeId) {
        return findByRequesterIdAndAddresseeIdAndState(requesterId, addresseeId, State.PENDING);
    }

    /**
     * Every pending request between a pair, whichever way round it was sent.
     *
     * <p>One statement rather than two calls to {@link #findPending}, because the caller is a profile read and
     * the budget there is measured: {@code ProfileService.view} loads the gate, the relationship, the settings,
     * the profile row and the counts exactly once each, and its own javadoc warns that adding a per-field
     * lookup turns one profile read into a dozen queries. Two directions asked separately would have made this
     * the second-largest contributor to that budget for a value most profile reads do not even have.
     *
     * <p>Returns at most two rows — the pending state has a partial unique index per direction — so the caller
     * can sort them by direction in memory without a limit.
     */
    @Query("""
            SELECT r FROM FriendRequestEntity r
             WHERE r.state = :state
               AND ((r.requesterId = :viewerId AND r.addresseeId = :targetId)
                 OR (r.requesterId = :targetId AND r.addresseeId = :viewerId))
            """)
    List<FriendRequestEntity> findPendingBetween(@Param("viewerId") UUID viewerId,
                                                 @Param("targetId") UUID targetId,
                                                 @Param("state") State state);

    default List<FriendRequestEntity> findPendingBetween(UUID viewerId, UUID targetId) {
        return findPendingBetween(viewerId, targetId, State.PENDING);
    }

    /**
     * Whether {@code addresseeId} declined {@code requesterId} on or after {@code since}.
     *
     * <p>Backed by {@code socialgraph_friend_request_recent_declines_idx}. The answer is never surfaced to
     * the requester as a decline; see {@code FriendRequestService#send}.
     */
    @Query("""
            SELECT COUNT(r) > 0 FROM FriendRequestEntity r
             WHERE r.requesterId = :requesterId
               AND r.addresseeId = :addresseeId
               AND r.state = :declined
               AND r.decidedAt > :since
            """)
    boolean declinedSince(@Param("requesterId") UUID requesterId,
                          @Param("addresseeId") UUID addresseeId,
                          @Param("since") Instant since,
                          @Param("declined") State declined);

    default boolean declinedSince(UUID requesterId, UUID addresseeId, Instant since) {
        return declinedSince(requesterId, addresseeId, since, State.DECLINED);
    }

    // ------------------------------------------------------------------ incoming

    /**
     * Pending requests addressed to this account, newest first.
     *
     * <p>Split from {@link #findIncomingAfter} rather than written as
     * {@code (:after IS NULL OR r.createdAt < :after)}. PostgreSQL cannot infer the type of a parameter that
     * only ever appears in an {@code IS NULL} test, rejects the statement with "could not determine data type
     * of parameter", and that exact shape cost a 500 on every timeline first page elsewhere in this codebase
     * before it was caught.
     */
    @Query("""
            SELECT r FROM FriendRequestEntity r
             WHERE r.addresseeId = :userId
               AND r.state = :state
             ORDER BY r.createdAt DESC
            """)
    List<FriendRequestEntity> findIncomingFirstPage(@Param("userId") UUID userId,
                                                    @Param("state") State state,
                                                    Limit limit);

    @Query("""
            SELECT r FROM FriendRequestEntity r
             WHERE r.addresseeId = :userId
               AND r.state = :state
               AND r.createdAt < :after
             ORDER BY r.createdAt DESC
            """)
    List<FriendRequestEntity> findIncomingAfter(@Param("userId") UUID userId,
                                                @Param("state") State state,
                                                @Param("after") Instant after,
                                                Limit limit);

    default List<FriendRequestEntity> findIncoming(UUID userId, Instant after, Limit limit) {
        return after == null
                ? findIncomingFirstPage(userId, State.PENDING, limit)
                : findIncomingAfter(userId, State.PENDING, after, limit);
    }

    /** Stable incoming pending queue; the literal state also permits the existing partial index. */
    @Query(value = """
            SELECT * FROM socialgraph_friend_request
             WHERE addressee_id = :userId AND state = 'PENDING'
             ORDER BY created_at DESC, id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FriendRequestEntity> findIncomingKeysetFirst(@Param("userId") UUID userId,
                                                     @Param("max") int max);

    @Query(value = """
            SELECT * FROM socialgraph_friend_request
             WHERE addressee_id = :userId AND state = 'PENDING'
               AND (created_at, id) < (:after, :afterId)
             ORDER BY created_at DESC, id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FriendRequestEntity> findIncomingKeysetAfter(@Param("userId") UUID userId,
                                                     @Param("after") Instant after,
                                                     @Param("afterId") UUID afterId,
                                                     @Param("max") int max);

    // ------------------------------------------------------------------ outgoing

    @Query("""
            SELECT r FROM FriendRequestEntity r
             WHERE r.requesterId = :userId
               AND r.state = :state
             ORDER BY r.createdAt DESC
            """)
    List<FriendRequestEntity> findOutgoingFirstPage(@Param("userId") UUID userId,
                                                    @Param("state") State state,
                                                    Limit limit);

    @Query("""
            SELECT r FROM FriendRequestEntity r
             WHERE r.requesterId = :userId
               AND r.state = :state
               AND r.createdAt < :after
             ORDER BY r.createdAt DESC
            """)
    List<FriendRequestEntity> findOutgoingAfter(@Param("userId") UUID userId,
                                                @Param("state") State state,
                                                @Param("after") Instant after,
                                                Limit limit);

    default List<FriendRequestEntity> findOutgoing(UUID userId, Instant after, Limit limit) {
        return after == null
                ? findOutgoingFirstPage(userId, State.PENDING, limit)
                : findOutgoingAfter(userId, State.PENDING, after, limit);
    }

    /** Stable outgoing pending queue; terminal requests never enter this read. */
    @Query(value = """
            SELECT * FROM socialgraph_friend_request
             WHERE requester_id = :userId AND state = 'PENDING'
             ORDER BY created_at DESC, id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FriendRequestEntity> findOutgoingKeysetFirst(@Param("userId") UUID userId,
                                                     @Param("max") int max);

    @Query(value = """
            SELECT * FROM socialgraph_friend_request
             WHERE requester_id = :userId AND state = 'PENDING'
               AND (created_at, id) < (:after, :afterId)
             ORDER BY created_at DESC, id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<FriendRequestEntity> findOutgoingKeysetAfter(@Param("userId") UUID userId,
                                                     @Param("after") Instant after,
                                                     @Param("afterId") UUID afterId,
                                                     @Param("max") int max);

    /** Badge count for the incoming tray. */
    long countByAddresseeIdAndState(UUID addresseeId, State state);

    default long countIncoming(UUID userId) {
        return countByAddresseeIdAndState(userId, State.PENDING);
    }
}
