package com.nexora.featureflags.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** JDBC access to {@code featureflags_config} and {@code featureflags_config_history}. */
@Component
public class RuntimeConfigStore {

    /** Distinct namespace (NXCF) for runtime-config key locks. */
    private static final int LOCK_CLASS = 0x4E584346;

    private final JdbcTemplate jdbc;

    public RuntimeConfigStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** One database snapshot: active overrides and the last version/actor of reverted keys. */
    public List<Row> all() {
        return jdbc.query("""
                SELECT key, value, updated_at, updated_by, version FROM featureflags_config
                UNION ALL
                SELECT h.key, NULL AS value, h.changed_at, h.changed_by, h.version FROM (
                  SELECT DISTINCT ON (key) key, changed_at, changed_by, version
                    FROM featureflags_config_history
                    ORDER BY key, version DESC, changed_at DESC, id DESC
                ) h
                WHERE NOT EXISTS (SELECT 1 FROM featureflags_config c WHERE c.key = h.key)
                """, (rs, i) -> new Row(rs.getString(1), rs.getString(2), rs.getTimestamp(3).toInstant(),
                rs.getObject(4, UUID.class), rs.getInt(5)));
    }

    /** Serializes a key even when it has no override row to lock. Collisions only serialize unrelated keys. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void lockKey(String key) {
        jdbc.query("SELECT pg_advisory_xact_lock(?, hashtext(?))",
                (ResultSetExtractor<Void>) rs -> null, LOCK_CLASS, key);
    }

    /** The latest history metadata for a key with no override, or empty before its first change. */
    public Optional<Row> reverted(String key) {
        return jdbc.query("""
                SELECT key, NULL AS value, changed_at, changed_by, version
                  FROM featureflags_config_history WHERE key = ?
                  ORDER BY version DESC, changed_at DESC, id DESC LIMIT 1
                """, (rs, i) -> new Row(rs.getString(1), rs.getString(2), rs.getTimestamp(3).toInstant(),
                rs.getObject(4, UUID.class), rs.getInt(5)), key).stream().findFirst();
    }

    public Optional<Row> find(String key) {
        return jdbc.query("""
                SELECT key, value, updated_at, updated_by, version FROM featureflags_config WHERE key = ? FOR UPDATE
                """, (rs, i) -> new Row(rs.getString(1), rs.getString(2), rs.getTimestamp(3).toInstant(),
                rs.getObject(4, UUID.class), rs.getInt(5)), key).stream().findFirst();
    }

    public void upsert(String key, String value, String valueType, String description, BigDecimal min,
                       BigDecimal max, UUID actor, Instant now, int version) {
        jdbc.update("""
                INSERT INTO featureflags_config
                    (key, value, value_type, description, min_value, max_value, updated_at, updated_by, version)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (key) DO UPDATE
                   SET value = EXCLUDED.value, value_type = EXCLUDED.value_type, description = EXCLUDED.description,
                       min_value = EXCLUDED.min_value, max_value = EXCLUDED.max_value,
                       updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by, version = EXCLUDED.version
                """, key, value, valueType, description, min, max, Timestamp.from(now), actor, version);
    }

    public boolean delete(String key) {
        return jdbc.update("DELETE FROM featureflags_config WHERE key = ?", key) == 1;
    }

    public void appendHistory(UUID id, String key, String oldValue, String newValue, int version, String reason,
                              UUID actor, Instant now) {
        jdbc.update("""
                INSERT INTO featureflags_config_history
                    (id, key, old_value, new_value, version, reason, changed_by, changed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, id, key, oldValue, newValue, version, reason, actor, Timestamp.from(now));
    }

    /** The highest version ever recorded for a key, so a revert-then-set keeps counting upwards. */
    public int lastVersion(String key) {
        Integer v = jdbc.queryForObject(
                "SELECT coalesce(max(version), 0) FROM featureflags_config_history WHERE key = ?", Integer.class, key);
        return v == null ? 0 : v;
    }

    public List<HistoryRow> history(String key, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, key, old_value, new_value, version, reason, changed_by, changed_at
                  FROM featureflags_config_history WHERE key = ?
                """);
        List<Object> args = new ArrayList<>(List.of(key));
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', changed_at), id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', changed_at) DESC, id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), (rs, i) -> new HistoryRow(rs.getObject(1, UUID.class), rs.getString(2),
                rs.getString(3), rs.getString(4), rs.getInt(5), rs.getString(6), rs.getObject(7, UUID.class),
                rs.getTimestamp(8).toInstant()), args.toArray());
    }

    public record Row(String key, String value, Instant updatedAt, UUID updatedBy, int version) {
    }

    public record HistoryRow(UUID id, String key, String oldValue, String newValue, int version, String reason,
                             UUID changedBy, Instant changedAt) {
    }
}
