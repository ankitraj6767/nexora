package com.nexora.admin.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** JDBC access to {@code admin_announcement} and {@code admin_announcement_dismissal}. */
@Component
public class AnnouncementStore {

    private static final String COLUMNS = "id, title, body, severity, target::text AS target, starts_at, ends_at, "
            + "dismissible, created_by, created_at, updated_at, updated_by, withdrawn_at";

    private final JdbcTemplate jdbc;

    public AnnouncementStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(Row r) {
        jdbc.update("""
                INSERT INTO admin_announcement
                    (id, title, body, severity, target, starts_at, ends_at, dismissible, created_by, created_at,
                     updated_at, updated_by)
                VALUES (?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?, ?, ?)
                """, r.id(), r.title(), r.body(), r.severity(), r.targetJson(), Timestamp.from(r.startsAt()),
                ts(r.endsAt()), r.dismissible(), r.createdBy(), Timestamp.from(r.createdAt()),
                Timestamp.from(r.updatedAt()), r.updatedBy());
    }

    public boolean update(Row r) {
        return jdbc.update("""
                UPDATE admin_announcement
                   SET title = ?, body = ?, severity = ?, target = ?::jsonb, starts_at = ?, ends_at = ?,
                       dismissible = ?, updated_at = ?, updated_by = ?
                 WHERE id = ? AND withdrawn_at IS NULL
                """, r.title(), r.body(), r.severity(), r.targetJson(), Timestamp.from(r.startsAt()), ts(r.endsAt()),
                r.dismissible(), Timestamp.from(r.updatedAt()), r.updatedBy(), r.id()) == 1;
    }

    public boolean withdraw(UUID id, UUID actor, Instant now) {
        return jdbc.update("UPDATE admin_announcement SET withdrawn_at = ?, updated_at = ?, updated_by = ?"
                        + " WHERE id = ? AND withdrawn_at IS NULL",
                Timestamp.from(now), Timestamp.from(now), actor, id) == 1;
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<Row> findForUpdate(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM admin_announcement WHERE id = ? FOR UPDATE", mapper(), id)
                .stream().findFirst();
    }

    public Optional<Row> find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM admin_announcement WHERE id = ?", mapper(), id)
                .stream().findFirst();
    }

    /**
     * Staff list, newest first.
     *
     * @param status ACTIVE (live now), SCHEDULED (starts later), ENDED, WITHDRAWN, or null for all
     */
    public List<Row> list(String status, Instant now, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT " + COLUMNS + " FROM admin_announcement WHERE 1 = 1");
        List<Object> args = new ArrayList<>();
        Timestamp at = Timestamp.from(now);
        if ("ACTIVE".equals(status)) {
            sql.append(" AND withdrawn_at IS NULL AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?)");
            args.add(at);
            args.add(at);
        } else if ("SCHEDULED".equals(status)) {
            sql.append(" AND withdrawn_at IS NULL AND starts_at > ?");
            args.add(at);
        } else if ("ENDED".equals(status)) {
            sql.append(" AND withdrawn_at IS NULL AND ends_at IS NOT NULL AND ends_at <= ?");
            args.add(at);
        } else if ("WITHDRAWN".equals(status)) {
            sql.append(" AND withdrawn_at IS NOT NULL");
        }
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', created_at), id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), mapper(), args.toArray());
    }

    /** Live announcements, excluding any this viewer dismissed. Targeting is applied by the caller. */
    public List<Row> live(UUID viewerId, Instant now, int limit) {
        Timestamp at = Timestamp.from(now);
        if (viewerId == null) {
            return jdbc.query("SELECT " + COLUMNS + " FROM admin_announcement"
                    + " WHERE withdrawn_at IS NULL AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?)"
                    + " ORDER BY starts_at DESC LIMIT ?", mapper(), at, at, limit);
        }
        return jdbc.query("SELECT " + COLUMNS + " FROM admin_announcement a"
                + " WHERE withdrawn_at IS NULL AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?)"
                + "   AND NOT EXISTS (SELECT 1 FROM admin_announcement_dismissal d"
                + "                    WHERE d.announcement_id = a.id AND d.user_id = ?)"
                + " ORDER BY starts_at DESC LIMIT ?", mapper(), at, at, viewerId, limit);
    }

    public void dismiss(UUID announcementId, UUID userId, Instant now) {
        jdbc.update("""
                INSERT INTO admin_announcement_dismissal (announcement_id, user_id, dismissed_at) VALUES (?, ?, ?)
                ON CONFLICT DO NOTHING
                """, announcementId, userId, Timestamp.from(now));
    }

    public long dismissals(UUID announcementId) {
        Long n = jdbc.queryForObject("SELECT count(*) FROM admin_announcement_dismissal WHERE announcement_id = ?",
                Long.class, announcementId);
        return n == null ? 0 : n;
    }

    public int eraseDismissalsOf(UUID userId) {
        return jdbc.update("DELETE FROM admin_announcement_dismissal WHERE user_id = ?", userId);
    }

    private static Timestamp ts(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }

    private static RowMapper<Row> mapper() {
        return (rs, i) -> new Row(rs.getObject("id", UUID.class), rs.getString("title"), rs.getString("body"),
                rs.getString("severity"), rs.getString("target"), rs.getTimestamp("starts_at").toInstant(),
                rs.getTimestamp("ends_at") == null ? null : rs.getTimestamp("ends_at").toInstant(),
                rs.getBoolean("dismissible"), rs.getObject("created_by", UUID.class),
                rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("updated_at").toInstant(),
                rs.getObject("updated_by", UUID.class),
                rs.getTimestamp("withdrawn_at") == null ? null : rs.getTimestamp("withdrawn_at").toInstant());
    }

    public record Row(UUID id, String title, String body, String severity, String targetJson, Instant startsAt,
                      Instant endsAt, boolean dismissible, UUID createdBy, Instant createdAt, Instant updatedAt,
                      UUID updatedBy, Instant withdrawnAt) {
    }
}
