package com.nexora.security.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * JDBC access to {@code security_account_risk} and {@code security_trust_override}.
 */
@Component
public class AccountRiskStore {

    /** Distinct transaction lock namespace (NXTO) for staff trust override decisions. */
    private static final int OVERRIDE_LOCK_CLASS = 0x4E58544F;

    private final JdbcTemplate jdbc;

    public AccountRiskStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Marks accounts for rescoring, creating a placeholder row where none exists. */
    public void markStale(Collection<UUID> userIds) {
        for (UUID userId : userIds) {
            jdbc.update("""
                    INSERT INTO security_account_risk (user_id, stale) VALUES (?, true)
                    ON CONFLICT (user_id) DO UPDATE SET stale = true
                    """, userId);
        }
    }

    /** The oldest stale rows, placeholders first. */
    public List<UUID> staleBatch(int limit) {
        return jdbc.queryForList("""
                SELECT user_id FROM security_account_risk
                 WHERE stale
                 ORDER BY computed_at NULLS FIRST
                 LIMIT ?
                """, UUID.class, limit);
    }

    /** Assessed rows older than {@code before}, for the periodic refresh (decay needs time, not events). */
    public List<UUID> agedBatch(Instant before, int limit) {
        return jdbc.queryForList("""
                SELECT user_id FROM security_account_risk
                 WHERE NOT stale AND computed_at < ?
                 ORDER BY computed_at
                 LIMIT ?
                """, UUID.class, Timestamp.from(before), limit);
    }

    public void save(UUID userId, int score, String trustLevel, String breakdownJson, int signalCount, Instant now) {
        jdbc.update("""
                INSERT INTO security_account_risk
                    (user_id, score, trust_level, breakdown, signal_count, stale, computed_at)
                VALUES (?, ?, ?, ?::jsonb, ?, false, ?)
                ON CONFLICT (user_id) DO UPDATE
                   SET score = EXCLUDED.score, trust_level = EXCLUDED.trust_level,
                       breakdown = EXCLUDED.breakdown, signal_count = EXCLUDED.signal_count,
                       stale = false, computed_at = EXCLUDED.computed_at
                """, userId, (short) score, trustLevel, breakdownJson, signalCount, Timestamp.from(now));
    }

    public Optional<RiskRow> find(UUID userId) {
        return jdbc.query("""
                SELECT user_id, score, trust_level, breakdown::text, signal_count, stale, computed_at
                  FROM security_account_risk WHERE user_id = ?
                """, (rs, i) -> new RiskRow(
                rs.getObject(1, UUID.class), rs.getInt(2), rs.getString(3), rs.getString(4), rs.getInt(5),
                rs.getBoolean(6), rs.getTimestamp(7) == null ? null : rs.getTimestamp(7).toInstant()),
                userId).stream().findFirst();
    }

    /** Assessed scores for a set of accounts. Placeholders (never computed) are omitted. */
    public Map<UUID, Integer> scores(Collection<UUID> userIds) {
        Map<UUID, Integer> out = new HashMap<>();
        if (userIds.isEmpty()) {
            return out;
        }
        jdbc.query("""
                        SELECT user_id, score FROM security_account_risk
                         WHERE user_id = ANY (?) AND computed_at IS NOT NULL
                        """,
                ps -> ps.setArray(1, ps.getConnection().createArrayOf("uuid", userIds.toArray())),
                rs -> {
                    out.put(rs.getObject(1, UUID.class), rs.getInt(2));
                });
        return out;
    }

    // ------------------------------------------------------------------ overrides

    /** Staff mutations serialize by canonical user ID even when no override row exists yet. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void lockOverride(UUID userId) {
        jdbc.query("SELECT pg_advisory_xact_lock(?, hashtext(?))",
                (ResultSetExtractor<Void>) rs -> null, OVERRIDE_LOCK_CLASS, userId.toString());
    }

    public Optional<OverrideRow> liveOverride(UUID userId, Instant now) {
        return jdbc.query("""
                SELECT user_id, trust_level, reason, set_by, created_at, expires_at, previous_level
                  FROM security_trust_override WHERE user_id = ? AND expires_at > ?
                """, (rs, i) -> new OverrideRow(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3),
                rs.getObject(4, UUID.class), rs.getTimestamp(5).toInstant(), rs.getTimestamp(6).toInstant(),
                rs.getString(7)), userId, Timestamp.from(now)).stream().findFirst();
    }

    public void upsertOverride(UUID userId, String level, String reason, UUID setBy, Instant now,
                               Instant expiresAt, String previousLevel) {
        jdbc.update("""
                INSERT INTO security_trust_override
                    (user_id, trust_level, reason, set_by, created_at, expires_at, previous_level)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (user_id) DO UPDATE
                   SET trust_level = EXCLUDED.trust_level, reason = EXCLUDED.reason, set_by = EXCLUDED.set_by,
                       created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at,
                       previous_level = EXCLUDED.previous_level
                """, userId, level, reason, setBy, Timestamp.from(now), Timestamp.from(expiresAt), previousLevel);
    }

    public boolean deleteOverride(UUID userId) {
        return jdbc.update("DELETE FROM security_trust_override WHERE user_id = ?", userId) == 1;
    }

    /** A stale worker observation must not delete an override renewed before this statement. */
    public boolean deleteExpiredOverride(UUID userId, Instant cutoff) {
        return jdbc.update("DELETE FROM security_trust_override WHERE user_id = ? AND expires_at <= ?",
                userId, Timestamp.from(cutoff)) == 1;
    }

    /** Overrides that expired, so their accounts' cached principals can be refreshed. */
    public List<UUID> expiredOverrides(Instant now, int limit) {
        return jdbc.queryForList("""
                SELECT user_id FROM security_trust_override WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
                """, UUID.class, Timestamp.from(now), limit);
    }

    // ------------------------------------------------------------------ types

    public record RiskRow(UUID userId, int score, String trustLevel, String breakdownJson, int signalCount,
                          boolean stale, Instant computedAt) {
    }

    public record OverrideRow(UUID userId, String trustLevel, String reason, UUID setBy, Instant createdAt,
                              Instant expiresAt, String previousLevel) {
    }
}
