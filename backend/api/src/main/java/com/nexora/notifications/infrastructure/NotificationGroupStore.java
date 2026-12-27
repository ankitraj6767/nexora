package com.nexora.notifications.infrastructure;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationGroup;
import com.nexora.platform.id.Uuid7;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.Duration;
import java.util.Set;
import java.util.Map;
import java.util.LinkedHashMap;
import java.util.function.Consumer;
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

    private final NotificationGroupLedgerSupport ledger;
    private static final Duration RETENTION = Duration.ofDays(90);

    public NotificationGroupStore(JdbcTemplate jdbc) { this(jdbc, null); }

    @Autowired
    public NotificationGroupStore(JdbcTemplate jdbc, NotificationGroupLedgerSupport ledger) {
        this.jdbc = jdbc;
        this.ledger = ledger;
    }

    private boolean ready() { return ledger != null && ledger.schemaReady(); }

    public GroupResult record(UUID recipientId, NotificationCategory category, String targetType,
                              UUID targetId, UUID actorId, Instant now) {
        if (ledger == null) return recordLegacy(recipientId, category, targetType, targetId, actorId, now);
        // Without a proven schema, a compatible writer must not use a legacy UPSERT that could mutate
        // an already-complete group. Retain the ordinary base notification, without grouped metadata.
        if (!ready()) return new GroupResult(null, true);
        jdbc.queryForList("""
                SELECT pg_advisory_xact_lock(hashtextextended(
                    concat('nexora:notifications:group-write:v1:', ?::text, ':', ?::text,
                       ':', coalesce(?::text,''), ':', ?::text), 0))
                """, recipientId, category.name(), targetType, targetId);
        var open = jdbc.query("""
                SELECT id, actor_ledger_complete, actor_count, first_at, last_at
                FROM notifications_group WHERE recipient_id=? AND category=?
                  AND target_type IS NOT DISTINCT FROM ? AND target_id IS NOT DISTINCT FROM ?
                  AND read_at IS NULL ORDER BY id FOR NO KEY UPDATE
                """, (rs,n) -> state(rs), recipientId, category.name(), targetType, targetId);
        for (var g : open) {
            if (g.firstAt().compareTo(now.minus(RETENTION)) <= 0 || !hasFront(g.id(), recipientId)
                    || g.complete() != ledger.writesEnabled() || (g.complete() && !consistent(g))) {
                close(g.id(), now);
            } else if (g.complete()) {
                if (insertActor(g.id(), actorId, now) == 1) recompute(g.id());
                return new GroupResult(g.id(), false);
            }
        }
        if (!ledger.writesEnabled()) return recordLegacy(recipientId, category, targetType, targetId, actorId, now);
        UUID id = Uuid7.generate();
        jdbc.update("""
                INSERT INTO notifications_group (id,recipient_id,category,target_type,target_id,actor_count,
                    recent_actor_ids,first_at,last_at,actor_ledger_complete)
                VALUES (?,?,?,?,?,1,ARRAY[?::uuid],?,?,true)
                """,id,recipientId,category.name(),targetType,targetId,actorId,utc(now),utc(now));
        insertActor(id,actorId,now);
        return new GroupResult(id,true);
    }

    private int insertActor(UUID group, UUID actor, Instant now) {
        return jdbc.update("""
                INSERT INTO notifications_group_actor(group_id,actor_id,occurred_at) VALUES (?,?,?)
                ON CONFLICT (group_id,actor_id) DO NOTHING
                """,group,actor,utc(now));
    }

    private record State(UUID id, boolean complete, int count, Instant firstAt, Instant lastAt) {}
    private static State state(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new State(rs.getObject("id",UUID.class),rs.getBoolean("actor_ledger_complete"),
                rs.getInt("actor_count"),rs.getTimestamp("first_at").toInstant(),
                rs.getTimestamp("last_at").toInstant());
    }

    private boolean hasFront(UUID id, UUID owner) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM notifications_notification WHERE group_id=? AND recipient_id=?)
                """,Boolean.class,id,owner));
    }

    private boolean consistent(State state) {
        return state.complete() && Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT count(*)=? AND max(occurred_at)=?
                FROM notifications_group_actor WHERE group_id=?
                """,Boolean.class,state.count(),utc(state.lastAt()),state.id()));
    }

    private void recompute(UUID id) {
        int total=jdbc.queryForObject("SELECT count(*) FROM notifications_group_actor WHERE group_id=?",Integer.class,id);
        if (total==0) {
            jdbc.update("DELETE FROM notifications_group WHERE id=?",id);
            return;
        }
        jdbc.update("""
                UPDATE notifications_group SET actor_count=?,
                  last_at=(SELECT max(occurred_at) FROM notifications_group_actor WHERE group_id=?),
                  recent_actor_ids=ARRAY(SELECT actor_id FROM notifications_group_actor WHERE group_id=?
                       ORDER BY occurred_at DESC,actor_id DESC LIMIT 3)
                WHERE id=?
                """,total,id,id,id);
    }

    public Optional<NotificationGroup> lockOwnedComplete(UUID id, UUID owner) {
        if (!ready()) return Optional.empty();
        var states=jdbc.query("""
                SELECT id,actor_ledger_complete,actor_count,first_at,last_at FROM notifications_group
                WHERE id=? AND recipient_id=? AND actor_ledger_complete FOR NO KEY UPDATE
                """,(rs,n)->state(rs),id,owner);
        return states.stream().findFirst().filter(this::consistent).filter(g->hasFront(id,owner))
                .flatMap(g->find(id));
    }

    public List<UUID> boundedActors(UUID id, int limit) {
        return jdbc.query("SELECT actor_id FROM notifications_group_actor WHERE group_id=? ORDER BY actor_id LIMIT ?",
                (rs,n)->rs.getObject(1,UUID.class),id,limit);
    }

    public Optional<NotificationGroup> visibleAggregate(NotificationGroup group, Set<UUID> excluded) {
        return jdbc.query(con -> {
            var ps=con.prepareStatement("""
                    SELECT count(*) AS total,max(occurred_at) AS last_at,
                       ARRAY(SELECT actor_id FROM notifications_group_actor
                             WHERE group_id=? AND NOT actor_id=ANY(?)
                             ORDER BY occurred_at DESC,actor_id DESC LIMIT 3) AS sample
                      FROM notifications_group_actor WHERE group_id=? AND NOT actor_id=ANY(?)
                    HAVING count(*)>0 AND EXISTS(SELECT 1 FROM notifications_notification
                             WHERE group_id=? AND recipient_id=? AND (actor_id IS NULL OR NOT actor_id=ANY(?)))
                    """);
            var arr=con.createArrayOf("uuid",excluded.toArray(UUID[]::new));
            ps.setObject(1,group.id());ps.setArray(2,arr);ps.setObject(3,group.id());ps.setArray(4,arr);
            ps.setObject(5,group.id());ps.setObject(6,group.recipientId());ps.setArray(7,arr);
            return ps;
        },(rs,n)->new NotificationGroup(group.id(),group.recipientId(),group.category(),
                group.targetType(),group.targetId(),rs.getInt("total"),
                List.of((UUID[])rs.getArray("sample").getArray()),rs.getTimestamp("last_at").toInstant()))
                .stream().findFirst();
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
     * actors, because the array only remembers three. Its count is therefore not presented as exact
     * grouped detail. A compatible writer calls this only for a proven migrated incomplete group.
     *
     * @return the group id, and whether this call created it
     */
    private GroupResult recordLegacy(UUID recipientId, NotificationCategory category, String targetType,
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

    public int retractBetween(UUID first, UUID second) {
        if (!ready()) return 0;
        var states = jdbc.query("""
                SELECT id,actor_ledger_complete,actor_count,first_at,last_at,recipient_id
                FROM notifications_group g
                WHERE ((recipient_id=? AND (recent_actor_ids @> ARRAY[?::uuid] OR EXISTS
                    (SELECT 1 FROM notifications_group_actor a WHERE a.group_id=g.id AND a.actor_id=?)))
                    OR (recipient_id=? AND (recent_actor_ids @> ARRAY[?::uuid] OR EXISTS
                    (SELECT 1 FROM notifications_group_actor a WHERE a.group_id=g.id AND a.actor_id=?))))
                ORDER BY id FOR NO KEY UPDATE
                """, (rs,n)->new OwnedState(state(rs),rs.getObject("recipient_id",UUID.class)),
                first,second,second,second,first,first);
        int removed=0;
        for(var row:states) removed+=retract(row.state(),row.owner().equals(first)?second:first);
        return removed;
    }

    private record OwnedState(State state, UUID owner) {}

    public int eraseAccountContributions(UUID actor) {
        if (!ready()) return 0;
        var states=jdbc.query("""
                SELECT id,actor_ledger_complete,actor_count,first_at,last_at,recipient_id
                FROM notifications_group g
                WHERE recipient_id=? OR recent_actor_ids @> ARRAY[?::uuid] OR EXISTS
                    (SELECT 1 FROM notifications_group_actor a WHERE a.group_id=g.id AND a.actor_id=?)
                ORDER BY id FOR NO KEY UPDATE
                """,(rs,n)->new OwnedState(state(rs),rs.getObject("recipient_id",UUID.class)),actor,actor,actor);
        int removed=0;
        for(var row:states) {
            if(row.owner().equals(actor)) removed+=jdbc.update("DELETE FROM notifications_group_actor WHERE group_id=?",row.state().id());
            else removed+=retract(row.state(),actor);
        }
        return removed;
    }

    private int retract(State state,UUID actor) {
        boolean proven=consistent(state);
        int removed=jdbc.update("DELETE FROM notifications_group_actor WHERE group_id=? AND actor_id=?",state.id(),actor);
        if(proven) recompute(state.id());
        else jdbc.update("""
                UPDATE notifications_group SET actor_ledger_complete=false,
                    recent_actor_ids=array_remove(recent_actor_ids,?::uuid) WHERE id=?
                """,actor,state.id());
        return removed;
    }

    public int pruneExpired(Instant now,int limit) {
        if(!ready()) return 0;
        return jdbc.update("""
                DELETE FROM notifications_group WHERE id IN
                    (SELECT id FROM notifications_group WHERE first_at<=?
                     ORDER BY first_at,id LIMIT ? FOR UPDATE SKIP LOCKED)
                """,utc(now.minus(RETENTION)),limit);
    }

    /** Read-only export: the worker runs on the primary. No contributor IDs are exported. */
    public void exportVisibleComplete(UUID owner, Set<UUID> excluded, Consumer<Map<String,Object>> sink) {
        if (!ready()) return;
        jdbc.query(con -> {
            var ps=con.prepareStatement("""
                    SELECT g.id,g.category,g.target_type,g.target_id,g.read_at,v.total,v.first_at,v.last_at
                    FROM notifications_group g
                    CROSS JOIN LATERAL (
                        SELECT count(*) AS all_count,max(occurred_at) AS all_last,
                         count(*) FILTER (WHERE NOT actor_id=ANY(?)) AS total,
                         min(occurred_at) FILTER (WHERE NOT actor_id=ANY(?)) AS first_at,
                         max(occurred_at) FILTER (WHERE NOT actor_id=ANY(?)) AS last_at
                         FROM notifications_group_actor WHERE group_id=g.id
                    ) v
                    WHERE g.recipient_id=? AND g.actor_ledger_complete
                       AND v.all_count=g.actor_count AND v.all_last=g.last_at AND v.total>0
                       AND EXISTS(SELECT 1 FROM notifications_notification n
                           WHERE n.group_id=g.id AND n.recipient_id=g.recipient_id
                             AND (n.actor_id IS NULL OR NOT n.actor_id=ANY(?)))
                    ORDER BY v.first_at,g.id
                    """);
            var blocked=con.createArrayOf("uuid",excluded.toArray(UUID[]::new));
            ps.setArray(1,blocked);ps.setArray(2,blocked);ps.setArray(3,blocked);
            ps.setObject(4,owner);ps.setArray(5,blocked);ps.setFetchSize(500);
            return ps;
        },(org.springframework.jdbc.core.RowCallbackHandler) rs->{
            Map<String,Object> row=new LinkedHashMap<>();
            row.put("id",rs.getObject("id",UUID.class));
            row.put("category",rs.getString("category"));
            row.put("target_type",rs.getString("target_type"));
            row.put("target_id",rs.getObject("target_id",UUID.class));
            row.put("actor_count",rs.getLong("total"));
            row.put("read_at",rs.getObject("read_at",java.time.OffsetDateTime.class));
            row.put("first_at",rs.getObject("first_at",java.time.OffsetDateTime.class));
            row.put("last_at",rs.getObject("last_at",java.time.OffsetDateTime.class));
            sink.accept(row);
        });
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
     * @param groupId the open group this actor was added to, or null when schema proof is unavailable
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
