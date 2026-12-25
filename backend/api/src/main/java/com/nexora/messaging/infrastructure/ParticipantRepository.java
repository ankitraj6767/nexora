package com.nexora.messaging.infrastructure;

import com.nexora.messaging.domain.ParticipantEntity;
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
public interface ParticipantRepository
        extends JpaRepository<ParticipantEntity, ParticipantEntity.Key> {

    /**
     * The membership check every read and write in the module starts with.
     *
     * <p>Filters {@code leftAt IS NULL} in the query rather than leaving it to the caller. A caller that fetched a
     * departed membership and then remembered to check would work; a caller that forgot would grant a former
     * member access to messages sent after they left, and that has to be impossible rather than merely unlikely.
     */
    @Query("""
            SELECT p FROM ParticipantEntity p
             WHERE p.conversationId = :conversationId AND p.userId = :userId AND p.leftAt IS NULL
            """)
    Optional<ParticipantEntity> findActive(@Param("conversationId") UUID conversationId,
                                           @Param("userId") UUID userId);

    /** Includes departed rows. For re-adding a former member and for evidence attribution. */
    @Query("""
            SELECT p FROM ParticipantEntity p
             WHERE p.conversationId = :conversationId AND p.userId = :userId
            """)
    Optional<ParticipantEntity> findIncludingLeft(@Param("conversationId") UUID conversationId,
                                                  @Param("userId") UUID userId);

    @Query("""
            SELECT p FROM ParticipantEntity p
             WHERE p.conversationId = :conversationId AND p.leftAt IS NULL
             ORDER BY p.joinedAt ASC
            """)
    List<ParticipantEntity> findActiveMembers(@Param("conversationId") UUID conversationId);

    /**
     * Every active membership across a page of conversations, in one query.
     *
     * <p>What keeps the inbox from being N+1. Thirty conversations means one query here, not thirty — and the
     * participant list is needed for every row because a direct conversation is titled from the other side.
     */
    @Query("""
            SELECT p FROM ParticipantEntity p
             WHERE p.conversationId IN :conversationIds AND p.leftAt IS NULL
            """)
    List<ParticipantEntity> findActiveMembersIn(
            @Param("conversationIds") Collection<UUID> conversationIds);

    @Query("""
            SELECT p FROM ParticipantEntity p
             WHERE p.conversationId = :conversationId AND p.leftAt IS NULL AND p.role = 'ADMIN'
            """)
    List<ParticipantEntity> findAdmins(@Param("conversationId") UUID conversationId);

    @Query("""
            SELECT COUNT(p) FROM ParticipantEntity p
             WHERE p.conversationId = :conversationId AND p.leftAt IS NULL
            """)
    long countActiveMembers(@Param("conversationId") UUID conversationId);

    // ------------------------------------------------------------------ the inbox
    //
    // Ordered by the conversation's denormalised activity, clamped to each member's join time, so
    // a pre-join activity timestamp never needs to be returned as their pagination position. The
    // projector uses the same expression for the returned cursor field. Split first/next page for
    // the untyped-null reason documented on MessageRepository.

    @Query(value = """
            SELECT p.* FROM messaging_participant p
              JOIN messaging_conversation c ON c.id = p.conversation_id
             WHERE p.user_id = :userId AND p.left_at IS NULL
             ORDER BY GREATEST(COALESCE(c.last_message_at, c.created_at), p.joined_at) DESC
             LIMIT :size
            """, nativeQuery = true)
    List<ParticipantEntity> findInboxFirstPage(@Param("userId") UUID userId,
                                               @Param("size") int size);

    @Query(value = """
            SELECT p.* FROM messaging_participant p
              JOIN messaging_conversation c ON c.id = p.conversation_id
             WHERE p.user_id = :userId AND p.left_at IS NULL
               AND GREATEST(COALESCE(c.last_message_at, c.created_at), p.joined_at) < :before
             ORDER BY GREATEST(COALESCE(c.last_message_at, c.created_at), p.joined_at) DESC
             LIMIT :size
            """, nativeQuery = true)
    List<ParticipantEntity> findInboxAfter(@Param("userId") UUID userId,
                                           @Param("before") Instant before,
                                           @Param("size") int size);

    default List<ParticipantEntity> findInbox(UUID userId, Instant before, int size) {
        return before == null
                ? findInboxFirstPage(userId, size)
                : findInboxAfter(userId, before, size);
    }

    /**
     * Conversation ids the user shares with a given other account.
     *
     * <p>Used by the block cascade: blocking somebody must stop them reaching you, and the direct conversation is
     * the surface where that matters most.
     */
    @Query("""
            SELECT p.conversationId FROM ParticipantEntity p
             WHERE p.userId = :userId
               AND p.conversationId IN (
                   SELECT o.conversationId FROM ParticipantEntity o WHERE o.userId = :otherId)
            """)
    List<UUID> findSharedConversationIds(@Param("userId") UUID userId,
                                         @Param("otherId") UUID otherId);

    /**
     * Conversations with something unread, for the global badge.
     *
     * <h2>The {@code EXISTS} is doing something the conversation tail cannot</h2>
     * The obvious form — {@code c.last_message_at > p.last_read_at} — is wrong, and wrong in the most irritating
     * possible direction: <b>your own message makes your own conversation unread</b>. Send a message after reading a
     * thread and the tail moves past your read marker, so the badge lights up for something you just wrote. Every
     * user would see a permanent unread count they could not clear.
     *
     * <p>Unread has to mean "a message I did not send, newer than my marker", which is a property of the messages
     * rather than of the tail. The {@code EXISTS} expresses exactly that and prunes to one partition per
     * conversation, because it carries {@code conversation_id}.
     *
     * <p>{@code COALESCE} on the marker rather than an {@code IS NULL} branch: a participant who has never read
     * anything has {@code last_read_at IS NULL}, and comparing against NULL yields NULL, which is not true — so the
     * branchless form would silently exclude precisely the conversations that are entirely unread.
     *
     * <p>{@code LIMIT} is an explicit parameter rather than a {@code Limit} argument: Spring Data does not append a
     * limit to a native query, so a {@code Limit} here would be silently ignored and the badge would scan every
     * conversation the account has.
     */
    @Query(value = """
            SELECT p.conversation_id FROM messaging_participant p
             WHERE p.user_id = :userId
               AND p.left_at IS NULL
               AND EXISTS (
                   SELECT 1 FROM messaging_message m
                    WHERE m.conversation_id = p.conversation_id
                      AND m.sender_id <> :userId
                      AND m.deleted_at IS NULL
                      AND m.created_at > COALESCE(p.last_read_at, '-infinity'::timestamptz)
                      AND m.created_at >= p.joined_at
               )
             LIMIT :size
            """, nativeQuery = true)
    List<UUID> findConversationIdsWithUnread(@Param("userId") UUID userId, @Param("size") int size);
}
