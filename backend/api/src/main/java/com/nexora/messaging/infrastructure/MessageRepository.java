package com.nexora.messaging.infrastructure;

import com.nexora.messaging.domain.MessageEntity;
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

/**
 * Messages.
 *
 * <h2>Every query here is scoped by {@code conversationId}, except one that says why</h2>
 * {@code messaging_message} is {@code PARTITION BY HASH (conversation_id)} with sixteen partitions, so a
 * predicate carrying the conversation prunes to exactly one partition and a predicate without it touches all
 * sixteen. On the highest-write table in the system that is the difference between a point read and a fan-out.
 * {@link #findByIdAcrossPartitions} is the deliberate exception, used only by the human-initiated report path.
 *
 * <h2>Cursor pagination is split into two queries, and it has to be</h2>
 * The obvious single query — {@code AND (:before IS NULL OR m.createdAt < :before)} — does not work on
 * PostgreSQL. The driver sends an untyped null and the server refuses with <em>"could not determine data type of
 * parameter"</em>, so the endpoint 500s on the first page and works on every subsequent one: the most common
 * request there is, failing in the way least likely to be noticed in development. This repository is the fourth
 * place in the codebase to need the note, so it is written at the site rather than only referenced.
 */
@Repository
public interface MessageRepository extends JpaRepository<MessageEntity, MessageEntity.Key> {

    /** Transaction-scoped, namespaced lock for one keyed sender/conversation tuple. */
    @Query(value = "SELECT 1 FROM pg_advisory_xact_lock(1314409811, :key)", nativeQuery = true)
    int lockSendReceipt(@Param("key") int key);

    /** Includes historical and cleared keys; never infer a receipt from an old correlation id. */
    @Query("""
            SELECT m FROM MessageEntity m WHERE m.conversationId = :conversationId
              AND m.senderId = :senderId AND m.clientId = :clientId
            """)
    List<MessageEntity> findSendReceipts(@Param("conversationId") UUID conversationId,
                                         @Param("senderId") UUID senderId,
                                         @Param("clientId") String clientId, Limit limit);

    /**
     * One message, partition-pruned.
     *
     * <p>Returns unsent messages too, because the caller usually needs to render a tombstone or to check the
     * unsend window. Callers that must not serve deleted content check {@code isDeletedForEveryone()}.
     */
    @Query("""
            SELECT m FROM MessageEntity m
             WHERE m.conversationId = :conversationId AND m.id = :messageId
            """)
    Optional<MessageEntity> findInConversation(@Param("conversationId") UUID conversationId,
                                              @Param("messageId") UUID messageId);

    /**
     * One message by id alone, probing all sixteen partitions.
     *
     * <p>Costs sixteen index probes rather than one: no partition can be pruned, so each partition's primary-key
     * index is scanned on its leading column {@code id}. Acceptable only because the caller is
     * {@code MessageAccess.resolveForReader}, reached from report intake, which is human-initiated and rare.
     *
     * <p><b>Do not use this to render anything.</b> A list surface built on it multiplies the fan-out by the page
     * size.
     */
    @Query("SELECT m FROM MessageEntity m WHERE m.id = :messageId")
    Optional<MessageEntity> findByIdAcrossPartitions(@Param("messageId") UUID messageId);

    // ------------------------------------------------------------------ history

    /**
     * A conversation's history, newest first, first page.
     *
     * <p>Bounded below by {@code joinedAt}: messages predating the caller's membership are not theirs to read.
     * That bound is in the query as well as on the entity because the two protect against different mistakes —
     * this one keeps the page cheap and correct, the entity check keeps a caller who fetched by id from serving
     * it.
     */
    @Query("""
            SELECT m FROM MessageEntity m
             WHERE m.conversationId = :conversationId
               AND m.createdAt >= :joinedAt
             ORDER BY m.createdAt DESC, m.id DESC
            """)
    List<MessageEntity> findHistoryFirstPage(@Param("conversationId") UUID conversationId,
                                            @Param("joinedAt") Instant joinedAt,
                                            Limit limit);

    @Query("""
            SELECT m FROM MessageEntity m
             WHERE m.conversationId = :conversationId
               AND m.createdAt >= :joinedAt
               AND m.createdAt < :before
             ORDER BY m.createdAt DESC, m.id DESC
            """)
    List<MessageEntity> findHistoryAfter(@Param("conversationId") UUID conversationId,
                                         @Param("joinedAt") Instant joinedAt,
                                         @Param("before") Instant before,
                                         Limit limit);

    /** Visible message history, ahead of pagination. The partition-local hidden lookup is exact. */
    @Query(value = """
            SELECT m.* FROM messaging_message m
             WHERE m.conversation_id = :conversationId AND m.created_at >= :joinedAt
               AND NOT EXISTS (SELECT 1 FROM messaging_message_hidden h
                                WHERE h.conversation_id = m.conversation_id
                                  AND h.message_id = m.id AND h.user_id = :viewerId)
             ORDER BY m.created_at DESC, m.id DESC LIMIT :pageLimit
            """, nativeQuery = true)
    List<MessageEntity> findVisibleHistoryFirst(@Param("conversationId") UUID conversationId,
                                                @Param("viewerId") UUID viewerId,
                                                @Param("joinedAt") Instant joinedAt,
                                                @Param("pageLimit") int pageLimit);

    @Query(value = """
            SELECT m.* FROM messaging_message m
             WHERE m.conversation_id = :conversationId AND m.created_at >= :joinedAt
               AND (m.created_at, m.id) < (:before, :beforeId)
               AND NOT EXISTS (SELECT 1 FROM messaging_message_hidden h
                                WHERE h.conversation_id = m.conversation_id
                                  AND h.message_id = m.id AND h.user_id = :viewerId)
             ORDER BY m.created_at DESC, m.id DESC LIMIT :pageLimit
            """, nativeQuery = true)
    List<MessageEntity> findVisibleHistoryAfter(@Param("conversationId") UUID conversationId,
                                                @Param("viewerId") UUID viewerId,
                                                @Param("joinedAt") Instant joinedAt,
                                                @Param("before") Instant before,
                                                @Param("beforeId") UUID beforeId,
                                                @Param("pageLimit") int pageLimit);

    /** Dispatches on the cursor so callers do not repeat the branch. */
    default List<MessageEntity> findHistory(UUID conversationId, Instant joinedAt, Instant before,
                                            Limit limit) {
        Instant floor = joinedAt == null ? Instant.EPOCH : joinedAt;
        return before == null
                ? findHistoryFirstPage(conversationId, floor, limit)
                : findHistoryAfter(conversationId, floor, before, limit);
    }

    /**
     * Batch hydration for reply previews.
     *
     * <p>Scoped by conversation, so a reply can only ever quote a message from its own conversation — which is
     * both a partition-pruning requirement and an authorization one: without the scope, a crafted
     * {@code replyToMessageId} would render a preview of a message from a conversation the caller is not in.
     */
    @Query("""
            SELECT m FROM MessageEntity m
             WHERE m.conversationId = :conversationId AND m.id IN :ids
            """)
    List<MessageEntity> findAllInConversation(@Param("conversationId") UUID conversationId,
                                              @Param("ids") Collection<UUID> ids);

    // ------------------------------------------------------------------ counters

    /**
     * Unread count for one participant, capped.
     *
     * <p>The cap is passed to the query rather than applied afterwards, so PostgreSQL stops counting once it has
     * enough. Counting exactly is a range scan whose cost grows with how far behind the reader is — the worst
     * shape available, because the slowest inbox would belong to the user with the most unread messages.
     */
    @Query(value = """
            SELECT count(*) FROM (
                SELECT 1 FROM messaging_message
                 WHERE conversation_id = :conversationId
                   AND created_at > :since
                   AND created_at >= :joinedAt
                   AND sender_id <> :readerId
                   AND deleted_at IS NULL
                 LIMIT :cap
            ) capped
            """, nativeQuery = true)
    long countUnreadCapped(@Param("conversationId") UUID conversationId,
                           @Param("readerId") UUID readerId,
                           @Param("since") Instant since,
                           @Param("joinedAt") Instant joinedAt,
                           @Param("cap") long cap);

    /**
     * Unread count for a participant who has never read anything.
     *
     * <p>The member's current join time is still a lower bound: a new or re-added member must not
     * receive a count of messages that they cannot read.
     */
    @Query(value = """
            SELECT count(*) FROM (
                SELECT 1 FROM messaging_message
                 WHERE conversation_id = :conversationId
                   AND created_at >= :joinedAt
                   AND sender_id <> :readerId
                   AND deleted_at IS NULL
                 LIMIT :cap
            ) capped
            """, nativeQuery = true)
    long countUnreadAllCapped(@Param("conversationId") UUID conversationId,
                              @Param("readerId") UUID readerId,
                              @Param("joinedAt") Instant joinedAt,
                              @Param("cap") long cap);

    /** Exact own visible unread count for the signed inbox; hidden rows never contribute. */
    @Query(value = """
            SELECT count(*) FROM (
                SELECT 1 FROM messaging_message m
                 WHERE m.conversation_id=:conversationId AND m.created_at>=:joinedAt
                   AND m.created_at>:since AND m.sender_id<>:readerId AND m.deleted_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM messaging_message_hidden h
                                    WHERE h.conversation_id=m.conversation_id AND h.message_id=m.id
                                      AND h.user_id=:readerId)
                 LIMIT :cap
            ) capped
            """, nativeQuery = true)
    long countVisibleUnreadCapped(@Param("conversationId") UUID conversationId, @Param("readerId") UUID readerId,
                                  @Param("joinedAt") Instant joinedAt, @Param("since") Instant since,
                                  @Param("cap") long cap);

    @Query(value = """
            SELECT count(*) FROM (
                SELECT 1 FROM messaging_message m
                 WHERE m.conversation_id=:conversationId AND m.created_at>=:joinedAt
                   AND m.sender_id<>:readerId AND m.deleted_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM messaging_message_hidden h
                                    WHERE h.conversation_id=m.conversation_id AND h.message_id=m.id
                                      AND h.user_id=:readerId)
                 LIMIT :cap
            ) capped
            """, nativeQuery = true)
    long countVisibleUnreadAllCapped(@Param("conversationId") UUID conversationId, @Param("readerId") UUID readerId,
                                     @Param("joinedAt") Instant joinedAt, @Param("cap") long cap);

    @Modifying
    @Query(value = """
            UPDATE messaging_message
               SET reaction_count = GREATEST(0, reaction_count + :delta)
             WHERE id = :messageId AND conversation_id = :conversationId
            """, nativeQuery = true)
    int adjustReactionCount(@Param("conversationId") UUID conversationId,
                            @Param("messageId") UUID messageId,
                            @Param("delta") int delta);

    // ------------------------------------------------------------------ evidence and abuse signals

    /**
     * The messages inside a report's fixed evidence window, oldest first.
     *
     * <p>Includes unsent messages: the window is a snapshot of what was reported, and letting the reported party
     * erase the evidence by unsending would make reporting harassment useless. The body of an unsent message is
     * null by then, which the projection reports as {@code unsentAfterReport} rather than as an empty message.
     */
    @Query("""
            SELECT m FROM MessageEntity m
             WHERE m.conversationId = :conversationId
               AND m.createdAt >= :from
               AND m.createdAt <= :to
             ORDER BY m.createdAt ASC, m.id ASC
            """)
    List<MessageEntity> findEvidenceWindow(@Param("conversationId") UUID conversationId,
                                           @Param("from") Instant from,
                                           @Param("to") Instant to,
                                           Limit limit);

    /**
     * How many distinct recipients this sender has sent the same body to recently.
     *
     * <p>The cross-recipient duplicate signal for DM spam (T-17). Exact SimHash equality only — Hamming-distance
     * search needs a specialised index or a full scan, and this is called on the write path.
     *
     * <p>Counts conversations rather than messages, because ten identical messages to one person is a different
     * problem (and is caught by the per-pair brake) from one identical message to ten people.
     */
    @Query(value = """
            SELECT count(DISTINCT conversation_id) FROM messaging_message
             WHERE sender_id = :senderId
               AND simhash = :simhash
               AND created_at > :since
            """, nativeQuery = true)
    long countRecentDuplicateRecipients(@Param("senderId") UUID senderId,
                                        @Param("simhash") long simhash,
                                        @Param("since") Instant since);

    /** How many messages this sender has put into this conversation recently. The per-pair brake. */
    @Query("""
            SELECT COUNT(m) FROM MessageEntity m
             WHERE m.conversationId = :conversationId
               AND m.senderId = :senderId
               AND m.createdAt > :since
            """)
    long countBySenderInConversationSince(@Param("conversationId") UUID conversationId,
                                          @Param("senderId") UUID senderId,
                                          @Param("since") Instant since);

    /** Backlog size for a request being accepted, so the notification can say "3 messages". */
    @Query("""
            SELECT COUNT(m) FROM MessageEntity m
             WHERE m.conversationId = :conversationId AND m.deletedAt IS NULL
            """)
    int countLive(@Param("conversationId") UUID conversationId);

    /** The conversation's first message time, used as the floor for an evidence window. */
    @Query("""
            SELECT MIN(m.createdAt) FROM MessageEntity m WHERE m.conversationId = :conversationId
            """)
    Instant findFirstMessageAt(@Param("conversationId") UUID conversationId);
}
