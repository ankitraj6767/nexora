package com.nexora.admin.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** JDBC access to {@code admin_incident} (V1070). */
@Component
public class IncidentStore {

    private static final String COLUMNS = "id, title, severity, status, started_at, mitigated_at, resolved_at, "
            + "summary, runbook_id, created_by, created_at, updated_by, updated_at";

    private final JdbcTemplate jdbc;

    public IncidentStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(Row r) {
        jdbc.update("""
                INSERT INTO admin_incident
                    (id, title, severity, status, started_at, mitigated_at, resolved_at, summary, runbook_id,
                     created_by, created_at, updated_by, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, r.id(), r.title(), r.severity(), r.status(), Timestamp.from(r.startedAt()), ts(r.mitigatedAt()),
                ts(r.resolvedAt()), r.summary(), r.runbookId(), r.createdBy(), Timestamp.from(r.createdAt()),
                r.updatedBy(), Timestamp.from(r.updatedAt()));
    }

    public void update(Row r) {
        jdbc.update("""
                UPDATE admin_incident
                   SET title = ?, severity = ?, status = ?, started_at = ?, mitigated_at = ?, resolved_at = ?,
                       summary = ?, runbook_id = ?, updated_by = ?, updated_at = ?
                 WHERE id = ?
                """, r.title(), r.severity(), r.status(), Timestamp.from(r.startedAt()), ts(r.mitigatedAt()),
                ts(r.resolvedAt()), r.summary(), r.runbookId(), r.updatedBy(), Timestamp.from(r.updatedAt()), r.id());
    }

    /** The row, locked for the rest of the transaction so two updates to one incident serialise. */
    public Optional<Row> findForUpdate(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM admin_incident WHERE id = ? FOR UPDATE", mapper(), id)
                .stream().findFirst();
    }

    public Optional<Row> find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM admin_incident WHERE id = ?", mapper(), id)
                .stream().findFirst();
    }

    /**
     * Newest first by start time, keyset on {@code (started_at, id)}.
     *
     * @param status OPEN, MITIGATED, RESOLVED, UNRESOLVED (OPEN or MITIGATED), or null for all
     */
    public List<Row> list(String status, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT " + COLUMNS + " FROM admin_incident WHERE 1 = 1");
        List<Object> args = new ArrayList<>();
        if ("UNRESOLVED".equals(status)) {
            sql.append(" AND status <> 'RESOLVED'");
        } else if (status != null) {
            sql.append(" AND status = ?");
            args.add(status);
        }
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', started_at), id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', started_at) DESC, id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), mapper(), args.toArray());
    }

    /** Unresolved incidents counted by (status, severity). Served by the partial unresolved index. */
    public Map<String, Map<String, Long>> unresolvedCounts() {
        Map<String, Map<String, Long>> out = new LinkedHashMap<>();
        jdbc.query("""
                SELECT status, severity, count(*) AS n
                  FROM admin_incident
                 WHERE status <> 'RESOLVED'
                 GROUP BY status, severity
                """, (org.springframework.jdbc.core.RowCallbackHandler) rs ->
                out.computeIfAbsent(rs.getString("status"), k -> new LinkedHashMap<>())
                        .put(rs.getString("severity"), rs.getLong("n")));
        return out;
    }

    private static Timestamp ts(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }

    private static Instant instant(java.sql.ResultSet rs, String column) throws java.sql.SQLException {
        Timestamp value = rs.getTimestamp(column);
        return value == null ? null : value.toInstant();
    }

    private static RowMapper<Row> mapper() {
        return (rs, i) -> new Row(rs.getObject("id", UUID.class), rs.getString("title"), rs.getString("severity"),
                rs.getString("status"), instant(rs, "started_at"), instant(rs, "mitigated_at"),
                instant(rs, "resolved_at"), rs.getString("summary"), rs.getString("runbook_id"),
                rs.getObject("created_by", UUID.class), instant(rs, "created_at"),
                rs.getObject("updated_by", UUID.class), instant(rs, "updated_at"));
    }

    public record Row(UUID id, String title, String severity, String status, Instant startedAt, Instant mitigatedAt,
                      Instant resolvedAt, String summary, String runbookId, UUID createdBy, Instant createdAt,
                      UUID updatedBy, Instant updatedAt) {
    }
}
