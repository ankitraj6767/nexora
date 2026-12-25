package com.nexora.messaging.infrastructure;

import com.nexora.messaging.domain.MessageRequestEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface MessageRequestRepository extends JpaRepository<MessageRequestEntity, UUID> {

    /** Lock only a request addressed to the authenticated recipient before deciding it. */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM MessageRequestEntity r WHERE r.id = :id AND r.recipientId = :recipientId")
    Optional<MessageRequestEntity> findOwnedForDecision(@Param("id") UUID id,
                                                        @Param("recipientId") UUID recipientId);


    /**
     * The request row for a conversation, if there is one.
     *
     * <p>Backed by {@code messaging_request_unique (conversation_id, recipient_id)}. Consulted on the send path,
     * so it must stay a single indexed probe.
     */
    @Query("""
            SELECT r FROM MessageRequestEntity r
             WHERE r.conversationId = :conversationId AND r.recipientId = :recipientId
            """)
    Optional<MessageRequestEntity> find(@Param("conversationId") UUID conversationId,
                                        @Param("recipientId") UUID recipientId);

    /**
     * Any request on this conversation, in either direction.
     *
     * <p>Needed because a conversation's deliverability depends on the request that gates it regardless of which
     * side asked. Returns a list rather than one row: in principle both participants can have opened a request on
     * the same conversation, and silently picking one would make deliverability depend on row order.
     */
    @Query("SELECT r FROM MessageRequestEntity r WHERE r.conversationId = :conversationId")
    List<MessageRequestEntity> findAllForConversation(
            @Param("conversationId") UUID conversationId);

    @Query("""
            SELECT r FROM MessageRequestEntity r
             WHERE r.conversationId IN :conversationIds
            """)
    List<MessageRequestEntity> findAllForConversations(
            @Param("conversationIds") Collection<UUID> conversationIds);

    /** The recipient's pending requests, newest first. */
    @Query("""
            SELECT r FROM MessageRequestEntity r
             WHERE r.recipientId = :recipientId AND r.state = 'PENDING'
             ORDER BY r.createdAt DESC
            """)
    List<MessageRequestEntity> findPendingFor(@Param("recipientId") UUID recipientId, Limit limit);

    @Query("""
            SELECT COUNT(r) FROM MessageRequestEntity r
             WHERE r.recipientId = :recipientId AND r.state = 'PENDING'
            """)
    long countPendingFor(@Param("recipientId") UUID recipientId);

    /**
     * Whether this pair has a declined request, in either direction.
     *
     * <p>Consulted before opening a new conversation, so that declining does not merely close one thread while
     * leaving the requester free to open another. Without this, a decline would be trivially defeated by tapping
     * "Message" again — which is the behaviour the silent decline is specifically designed to avoid rewarding.
     */
    @Query("""
            SELECT COUNT(r) > 0 FROM MessageRequestEntity r
             WHERE r.state = 'DECLINED'
               AND ((r.requesterId = :a AND r.recipientId = :b)
                 OR (r.requesterId = :b AND r.recipientId = :a))
            """)
    boolean existsDeclinedBetween(@Param("a") UUID a, @Param("b") UUID b);
}
