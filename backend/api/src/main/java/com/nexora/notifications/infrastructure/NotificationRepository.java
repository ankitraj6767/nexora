package com.nexora.notifications.infrastructure;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.domain.NotificationEntity;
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
public interface NotificationRepository
        extends JpaRepository<NotificationEntity, NotificationEntity.Key> {

    /**
     * One page of a recipient's tray, newest first.
     *
     * <p>Split from {@link #findForRecipientBefore} rather than using {@code (:before IS NULL OR ...)}, which
     * PostgreSQL rejects for a parameter it can only see inside an {@code IS NULL} test. That shape cost a 500
     * on every timeline first page elsewhere in this codebase before it was caught.
     */
    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
             ORDER BY n.createdAt DESC, n.id DESC
            """)
    List<NotificationEntity> findForRecipientFirstPage(@Param("recipientId") UUID recipientId, Limit limit);

    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND n.createdAt < :before
             ORDER BY n.createdAt DESC, n.id DESC
            """)
    List<NotificationEntity> findForRecipientBefore(@Param("recipientId") UUID recipientId,
                                                    @Param("before") Instant before,
                                                    Limit limit);

    /** Exact composite continuation; timestamps alone cannot distinguish rows created together. */
    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND (n.createdAt < :before OR (n.createdAt = :before AND n.id < :beforeId))
             ORDER BY n.createdAt DESC, n.id DESC
            """)
    List<NotificationEntity> findForRecipientAfterKey(@Param("recipientId") UUID recipientId,
                                                     @Param("before") Instant before,
                                                     @Param("beforeId") UUID beforeId,
                                                     Limit limit);

    /** Optional complete internal block snapshot prefilter; actorless system rows remain visible. */
    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND (n.actorId IS NULL OR n.actorId NOT IN :blockedIds)
             ORDER BY n.createdAt DESC,n.id DESC
            """)
    List<NotificationEntity> findForRecipientFirstPageExcluding(@Param("recipientId") UUID recipientId,
            @Param("blockedIds") Collection<UUID> blockedIds, Limit limit);

    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND (n.actorId IS NULL OR n.actorId NOT IN :blockedIds)
               AND (n.createdAt < :before OR (n.createdAt = :before AND n.id < :beforeId))
             ORDER BY n.createdAt DESC,n.id DESC
            """)
    List<NotificationEntity> findForRecipientAfterKeyExcluding(@Param("recipientId") UUID recipientId,
            @Param("blockedIds") Collection<UUID> blockedIds, @Param("before") Instant before,
            @Param("beforeId") UUID beforeId, Limit limit);

    default List<NotificationEntity> findForRecipient(UUID recipientId, Instant before, Limit limit) {
        return before == null
                ? findForRecipientFirstPage(recipientId, limit)
                : findForRecipientBefore(recipientId, before, limit);
    }

    /** The same page restricted to a set of categories, for the tray's tabs. */
    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND n.category IN :categories
             ORDER BY n.createdAt DESC, n.id DESC
            """)
    List<NotificationEntity> findByCategoriesFirstPage(@Param("recipientId") UUID recipientId,
                                                       @Param("categories")
                                                       Collection<NotificationCategory> categories,
                                                       Limit limit);

    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND n.category IN :categories
               AND n.createdAt < :before
             ORDER BY n.createdAt DESC, n.id DESC
            """)
    List<NotificationEntity> findByCategoriesBefore(@Param("recipientId") UUID recipientId,
                                                    @Param("categories")
                                                    Collection<NotificationCategory> categories,
                                                    @Param("before") Instant before,
                                                    Limit limit);

    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND n.category IN :categories
               AND (n.createdAt < :before OR (n.createdAt = :before AND n.id < :beforeId))
             ORDER BY n.createdAt DESC, n.id DESC
            """)
    List<NotificationEntity> findByCategoriesAfterKey(@Param("recipientId") UUID recipientId,
                                                     @Param("categories") Collection<NotificationCategory> categories,
                                                     @Param("before") Instant before,
                                                     @Param("beforeId") UUID beforeId,
                                                     Limit limit);

    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId AND n.category IN :categories
               AND (n.actorId IS NULL OR n.actorId NOT IN :blockedIds)
             ORDER BY n.createdAt DESC,n.id DESC
            """)
    List<NotificationEntity> findByCategoriesFirstPageExcluding(@Param("recipientId") UUID recipientId,
            @Param("categories") Collection<NotificationCategory> categories,
            @Param("blockedIds") Collection<UUID> blockedIds, Limit limit);

    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.recipientId = :recipientId AND n.category IN :categories
               AND (n.actorId IS NULL OR n.actorId NOT IN :blockedIds)
               AND (n.createdAt < :before OR (n.createdAt = :before AND n.id < :beforeId))
             ORDER BY n.createdAt DESC,n.id DESC
            """)
    List<NotificationEntity> findByCategoriesAfterKeyExcluding(@Param("recipientId") UUID recipientId,
            @Param("categories") Collection<NotificationCategory> categories,
            @Param("blockedIds") Collection<UUID> blockedIds, @Param("before") Instant before,
            @Param("beforeId") UUID beforeId, Limit limit);

    default List<NotificationEntity> findByCategories(UUID recipientId,
                                                      Collection<NotificationCategory> categories,
                                                      Instant before, Limit limit) {
        if (categories.isEmpty()) {
            return List.of();
        }
        return before == null
                ? findByCategoriesFirstPage(recipientId, categories, limit)
                : findByCategoriesBefore(recipientId, categories, before, limit);
    }

    /**
     * Unread count for the badge.
     *
     * <p>Backed by the partial index on {@code read_at IS NULL}, so the count stays cheap as the read history
     * grows — which it does without bound, while the unread set stays small.
     */
    @Query("""
            SELECT COUNT(n) FROM NotificationEntity n
             WHERE n.recipientId = :recipientId AND n.readAt IS NULL
            """)
    long countUnread(@Param("recipientId") UUID recipientId);

    /** An exact visible aggregate for a nonempty, complete block snapshot. Null actors are system notices. */
    @Query("""
            SELECT COUNT(n) FROM NotificationEntity n
             WHERE n.recipientId = :recipientId AND n.readAt IS NULL
               AND (n.actorId IS NULL OR n.actorId NOT IN :blockedIds)
            """)
    long countUnreadExcluding(@Param("recipientId") UUID recipientId,
                              @Param("blockedIds") Collection<UUID> blockedIds);

    /**
     * Loads one notification, scoped to its recipient.
     *
     * <p>Scoped in the query rather than checked after loading, so one user can never mark another's
     * notification read even knowing its id.
     */
    @Query("""
            SELECT n FROM NotificationEntity n
             WHERE n.id = :id AND n.recipientId = :recipientId
            """)
    Optional<NotificationEntity> findOwned(@Param("id") UUID id,
                                           @Param("recipientId") UUID recipientId);

    /**
     * Marks every unread notification read in one statement.
     *
     * <p>A bulk update rather than loading and mutating each row: a recipient returning after a week can have
     * thousands unread, and hydrating them into the session to set one timestamp each is pure waste.
     */
    @Modifying
    @Query("""
            UPDATE NotificationEntity n
               SET n.readAt = :now
             WHERE n.recipientId = :recipientId AND n.readAt IS NULL
            """)
    int markAllRead(@Param("recipientId") UUID recipientId, @Param("now") Instant now);

    /** Mark the currently visible tray; never report or mutate withheld rows as a user action. */
    @Modifying
    @Query("""
            UPDATE NotificationEntity n SET n.readAt = :now
             WHERE n.recipientId = :recipientId AND n.readAt IS NULL
               AND (n.actorId IS NULL OR n.actorId NOT IN :blockedIds)
            """)
    int markAllReadExcluding(@Param("recipientId") UUID recipientId, @Param("now") Instant now,
                             @Param("blockedIds") Collection<UUID> blockedIds);

    /**
     * Whether this exact notification already exists.
     *
     * <p>The idempotency guard for at-least-once event delivery. The drain worker can hand the same
     * {@code CommentCreated} to the handler twice, and without this the recipient would be told about one
     * comment twice.
     */
    @Query("""
            SELECT COUNT(n) > 0 FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND n.category = :category
               AND n.actorId = :actorId
               AND n.targetId = :targetId
            """)
    boolean exists(@Param("recipientId") UUID recipientId,
                   @Param("category") NotificationCategory category,
                   @Param("actorId") UUID actorId,
                   @Param("targetId") UUID targetId);

    /**
     * The same guard for a notification with no acting account.
     *
     * <h2>Why a second method rather than a null argument</h2>
     * {@link #exists} compares {@code n.actorId = :actorId}, and in SQL that is never true when the parameter is
     * null — {@code NULL = NULL} is unknown, not true. So passing a null actor into it does not find the
     * duplicate it is looking at; it reliably answers "no such notification exists" and the caller writes a
     * second row.
     *
     * <p>That was not hypothetical. Every {@code Notify.system} notification — event reminders and page
     * verification decisions — had <b>no idempotency protection at all</b>, because {@code NotificationService}
     * guarded the call on {@code actorId != null} and so skipped the check entirely for exactly the notifications
     * whose guard would not have worked anyway. Delivery is at-least-once, so a redelivered
     * {@code EventReminderDue} produced a second reminder. The two-branch shape looked deliberate, which is why
     * it survived.
     *
     * <p>{@code IS NULL} rather than a parameter, so the distinction cannot be re-collapsed by a caller passing
     * null to the wrong one.
     */
    @Query("""
            SELECT COUNT(n) > 0 FROM NotificationEntity n
             WHERE n.recipientId = :recipientId
               AND n.category = :category
               AND n.actorId IS NULL
               AND n.targetId = :targetId
            """)
    boolean existsSystemNotification(@Param("recipientId") UUID recipientId,
                                     @Param("category") NotificationCategory category,
                                     @Param("targetId") UUID targetId);

    /**
     * Deletes every notification between a pair, in <b>both</b> directions.
     *
     * <h2>Why this method did not exist, and why its absence mattered</h2>
     * This repository had no delete of any kind. {@code PRIVACY_MODEL.md} §4.1 states plainly that after A
     * blocks B, "A receives no notification originating from B, ever" and B receives none originating from A —
     * and there was no query capable of honouring it, so the rows simply stayed. The tray filters on read, so
     * nothing leaked; what a user saw instead was an unread count that would not clear and, on opening the
     * tray, fewer items than the badge promised. A safety action that visibly fails to tidy up reads as a
     * safety action that did not work.
     *
     * <h2>Both directions in one statement</h2>
     * The block is symmetric and so is this. Two calls would be two statements against a partitioned table for
     * one logical operation, and a consumer that made one call and forgot the other would produce exactly the
     * asymmetry the matrix forbids — B still holding notifications about A.
     *
     * <p>A hard delete, not a soft one. A notification is a transient nudge with a 90-day retention
     * ({@code PRIVACY_MODEL.md} §5); there is no appeal that restores one, and keeping tombstones for a
     * privacy action would mean the record of what B did to A survives the request to stop hearing about it.
     * The underlying content is untouched — comments and reactions are hidden by the read-time filter and kept
     * as possible case evidence, which is the matrix's "not deleted from the database" row.
     *
     * <p>Idempotent for free: a redelivered event finds nothing and returns zero.
     *
     * @return how many rows were removed
     */
    @Modifying
    @Query("""
            DELETE FROM NotificationEntity n
             WHERE (n.recipientId = :first  AND n.actorId = :second)
                OR (n.recipientId = :second AND n.actorId = :first)
            """)
    int deleteBetween(@Param("first") UUID first, @Param("second") UUID second);
}
