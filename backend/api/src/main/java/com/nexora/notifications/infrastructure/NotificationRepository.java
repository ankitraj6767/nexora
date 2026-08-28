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
}
