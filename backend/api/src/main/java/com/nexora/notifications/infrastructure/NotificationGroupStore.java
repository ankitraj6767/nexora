package com.nexora.notifications.infrastructure;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationGroup;
import com.nexora.platform.id.Uuid7;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Collapses many actors into one notification.
 *
 * <p>"Ankit and 14 others reacted to your post" is one row with {@code actor_count = 15}, not fifteen
 * notifications. Collapsing at write time rather than at render time is what keeps the unread badge
 * meaningful: fifteen rows would say "15 unread" about a single thing that happened, and a badge that
 * overstates is a badge people stop believing.
 *
 * <h2>Why JdbcTemplate and not a JPA repository</h2>
 * The whole operation is one {@code INSERT ... ON CONFLICT DO UPDATE} that increments a counter and appends to
 * a {@code uuid[]} with de-duplication and a length cap. Through JPA that becomes read-modify-write: two
 * concurrent reactions both read {@code actor_count = 3} and both write 4, and the count drifts down under
 * exactly the load that makes grouping worth having. There is no JPA equivalent of {@code ON CONFLICT}, so the
 * options were native SQL or a lock, and a lock on a hot post is worse.
 *
 * <p>The same reasoning produced {@code ReactionCounterStore}; this is the second instance of the pattern,
 * not a new one.
 */
@Component
public class NotificationGroupStore {

    /** Enough for "Ankit, Priya and 13 others". A fourth name does not fit any sensible line of text. */
    private static final int RECENT_ACTORS_KEPT = 3;

    private final JdbcTemplate jdbc;

    public NotificationGroupStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Adds an actor to the open group for this target, creating it if there is none.
     *
     * <p>The unique index covers only {@code read_at IS NULL}, so once the recipient reads a group the next
     * actor starts a fresh one. That is the correct behaviour: after you have seen "12 people reacted", the
     * thirteenth is new information rather than a correction to a number you already read.
     *
     * <p>Idempotent in the way that matters for at-least-once delivery — an actor already in
     * {@code recent_actor_ids} does not increment the count. It is not perfectly idempotent beyond three
     * actors, because the array only remembers three; the caller's own duplicate check
     * ({@code NotificationRepository.exists}) is what closes that gap, and this is the second line of defence
     * rather than the first.
     *
     * @return the group id, and whether this call created it
     */
    public GroupResult record(UUID recipientId, NotificationCategory category, String targetType,
                              UUID targetId, UUID actorId, Instant now) {
        UUID newId = Uuid7.generate();

        // COALESCE + array_position: only append when the actor is not already listed, and keep the newest
        // three. Doing this in SQL keeps the whole update atomic.
        // Every parameter carries an explicit cast, for the same reason as PairBudgetStore: a placeholder
        // whose only appearance is inside a CASE branch or an array subscript is not something PostgreSQL
        // will infer, and it rejects the statement rather than guessing.
        List<UUID> ids = jdbc.query("""
                        INSERT INTO notifications_group
                            (id, recipient_id, category, target_type, target_id,
                             actor_count, recent_actor_ids, first_at, last_at)
                        VALUES (?::uuid, ?::uuid, ?, ?, ?::uuid, 1, ARRAY[?::uuid],
                                ?::timestamptz, ?::timestamptz)
                        ON CONFLICT (recipient_id, category, target_type, target_id)
                            WHERE read_at IS NULL
                        DO UPDATE SET
                            actor_count = CASE
                                WHEN array_position(notifications_group.recent_actor_ids, ?::uuid) IS NULL
                                THEN notifications_group.actor_count + 1
                                ELSE notifications_group.actor_count
                            END,
                            recent_actor_ids = CASE
                                WHEN array_position(notifications_group.recent_actor_ids, ?::uuid) IS NULL
                                THEN (ARRAY[?::uuid] || notifications_group.recent_actor_ids)[1:?::int]
                                ELSE notifications_group.recent_actor_ids
                            END,
                            last_at = ?::timestamptz
                        RETURNING id
                        """,
                (rs, rowNum) -> rs.getObject("id", UUID.class),
                newId, recipientId, category.name(), targetType, targetId,
                actorId, utc(now), utc(now),
                actorId, actorId, actorId, RECENT_ACTORS_KEPT, utc(now));

        UUID groupId = ids.isEmpty() ? newId : ids.get(0);
        return new GroupResult(groupId, groupId.equals(newId));
    }

    /** Loads a group for rendering. */
    public Optional<NotificationGroup> find(UUID groupId) {
        return jdbc.query("""
                        SELECT id, recipient_id, category, target_type, target_id,
                               actor_count, recent_actor_ids, read_at, first_at, last_at
                          FROM notifications_group
                         WHERE id = ?
                        """,
                (rs, rowNum) -> {
                    java.sql.Array array = rs.getArray("recent_actor_ids");
                    UUID[] actors = array == null ? new UUID[0] : (UUID[]) array.getArray();
                    return new NotificationGroup(
                            rs.getObject("id", UUID.class),
                            rs.getObject("recipient_id", UUID.class),
                            NotificationCategory.valueOf(rs.getString("category")),
                            rs.getString("target_type"),
                            rs.getObject("target_id", UUID.class),
                            rs.getInt("actor_count"),
                            List.of(actors),
                            rs.getTimestamp("last_at").toInstant());
                }, groupId).stream().findFirst();
    }

    /**
     * Closes every open group for a recipient.
     *
     * <p>Called when the whole tray is marked read, so the next actor on any of those targets opens a fresh
     * group rather than silently incrementing a count nobody will look at again.
     */
    public int closeAllOpen(UUID recipientId, Instant now) {
        return jdbc.update("""
                UPDATE notifications_group
                   SET read_at = ?::timestamptz
                 WHERE recipient_id = ?::uuid AND read_at IS NULL
                """, utc(now), recipientId);
    }

    /**
     * Closes the open groups of these recipients that no notification row represents any more.
     *
     * <p>A group's visible face is the row that opened it. When a block purge deletes that row — its actor was the
     * blocked account — the group stays open with nothing to show for it, and the unique index then routes every
     * later actor on the same target into it: {@code record} reports "not created", {@code notify} writes no row,
     * and the recipient is never told about anybody's reaction or comment on that post again until they happen to
     * mark the whole tray read. Closing the orphan lets the next actor open a fresh group with a row of its own.
     * Served by {@code notifications_notification_group_idx}; idempotent.
     */
    public int closeOrphanedOpen(Collection<UUID> recipientIds, Instant now) {
        if (recipientIds.isEmpty()) {
            return 0;
        }
        return jdbc.update(con -> {
            var ps = con.prepareStatement("""
                    UPDATE notifications_group g
                       SET read_at = ?
                     WHERE g.recipient_id = ANY (?)
                       AND g.read_at IS NULL
                       AND NOT EXISTS (SELECT 1 FROM notifications_notification n WHERE n.group_id = g.id)
                    """);
            ps.setObject(1, utc(now));
            ps.setArray(2, con.createArrayOf("uuid", recipientIds.toArray()));
            return ps;
        });
    }

    public int close(UUID groupId, Instant now) {
        return jdbc.update("""
                UPDATE notifications_group
                   SET read_at = ?::timestamptz
                 WHERE id = ?::uuid AND read_at IS NULL
                """, utc(now), groupId);
    }

    /**
     * @param groupId the open group this actor was added to
     * @param created true when this call opened the group, which is what tells the caller whether to insert a
     *                notification row or leave the existing one to represent it
     */
    public record GroupResult(UUID groupId, boolean created) {
    }

    /** The canonical binding for a {@code timestamptz} parameter; see {@code PairBudgetStore.utc}. */
    private static java.time.OffsetDateTime utc(Instant instant) {
        return instant.atOffset(java.time.ZoneOffset.UTC);
    }

}
