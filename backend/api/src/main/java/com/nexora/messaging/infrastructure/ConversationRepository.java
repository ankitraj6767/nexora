package com.nexora.messaging.infrastructure;

import com.nexora.messaging.domain.ConversationEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface ConversationRepository extends JpaRepository<ConversationEntity, UUID> {

    /**
     * Finds an existing direct conversation by its canonical pair key.
     *
     * <p>The lookup that makes "message this person" idempotent. Backed by
     * {@code messaging_conversation_direct_key_unique}, a partial unique index on non-null keys — so a concurrent
     * second create fails on the constraint rather than succeeding, and the caller retries this read.
     */
    @Query("SELECT c FROM ConversationEntity c WHERE c.directKey = :directKey")
    Optional<ConversationEntity> findByDirectKey(@Param("directKey") String directKey);

    /** Serialize changes to an active member's conversation roster and group state. */
    @Query(value = """
            SELECT c.id FROM messaging_conversation c
             WHERE c.id=:id AND EXISTS (
                 SELECT 1 FROM messaging_participant p
                  WHERE p.conversation_id=c.id AND p.user_id=:userId AND p.left_at IS NULL
             )
             FOR UPDATE
            """, nativeQuery = true)
    List<UUID> lockMemberConversation(@Param("id") UUID id, @Param("userId") UUID userId);

    /** Concurrent send receipts increment exactly once and retain the newest full sort key. */
    @org.springframework.data.jpa.repository.Modifying(flushAutomatically = true)
    @Query(value = """
            UPDATE messaging_conversation
               SET message_count = message_count + 1,
                   last_message_id = CASE WHEN last_message_at IS NULL OR :sentAt > last_message_at
                         OR (:sentAt = last_message_at AND (last_message_id IS NULL OR :messageId > last_message_id))
                       THEN :messageId ELSE last_message_id END,
                   last_message_at = GREATEST(last_message_at, :sentAt)
             WHERE id = :conversationId
            """, nativeQuery = true)
    int appendMessageReceipt(@Param("conversationId") UUID conversationId, @Param("messageId") UUID messageId,
                             @Param("sentAt") java.time.Instant sentAt);

    /** Unsend may clear only the still-current tail; the count remains messages ever sent. */
    @org.springframework.data.jpa.repository.Modifying(flushAutomatically = true)
    @Query(value = """
            UPDATE messaging_conversation SET last_message_id = NULL
             WHERE id = :conversationId AND last_message_id = :messageId
            """, nativeQuery = true)
    int clearTailIfCurrent(@Param("conversationId") UUID conversationId, @Param("messageId") UUID messageId);

    @Query("SELECT c FROM ConversationEntity c WHERE c.id IN :ids")
    List<ConversationEntity> findAllByIdIn(@Param("ids") Collection<UUID> ids);
}
