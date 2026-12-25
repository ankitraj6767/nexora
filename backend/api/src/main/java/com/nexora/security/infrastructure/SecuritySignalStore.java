package com.nexora.security.infrastructure;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * JDBC access to {@code security_signal}.
 *
 * <p>JDBC rather than an entity because the write is an upsert on a partial unique index and the detail column is
 * {@code jsonb} — the two things Hibernate handles worst — and because no caller ever needs a managed object: a
 * signal is written once, counted, read in lists and triaged with one update.
 */
@Component
public class SecuritySignalStore {

    private static final TypeReference<Map<String, String>> DETAIL = new TypeReference<>() {
    };

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    public SecuritySignalStore(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /**
     * Inserts a signal, or adds {@code occurrences} to the existing row with the same dedupe key.
     */
    public void upsert(UUID id, String type, UUID subjectUserId, byte[] subjectHash, double score, String detector,
                       Map<String, String> detail, String dedupeKey, int occurrences, Instant firstSeen,
                       Instant lastSeen, Instant expiresAt) {
        String subjectType = subjectUserId != null ? "USER" : "KEY";
        jdbc.update("""
                        INSERT INTO security_signal
                            (id, signal_type, subject_type, subject_id, subject_hash, score, detector, detail,
                             first_seen_at, last_seen_at, expires_at, dedupe_key, occurrences)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?)
                        ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO UPDATE
                           SET occurrences  = security_signal.occurrences + EXCLUDED.occurrences,
                               last_seen_at = GREATEST(security_signal.last_seen_at, EXCLUDED.last_seen_at),
                               score        = GREATEST(security_signal.score, EXCLUDED.score)
                        """,
                id, type, subjectType, subjectUserId, subjectHash, (float) score, detector, toJson(detail),
                Timestamp.from(firstSeen), Timestamp.from(lastSeen),
                expiresAt == null ? null : Timestamp.from(expiresAt), dedupeKey, Math.max(1, occurrences));
    }

    /** Per-signal rows for one account inside the scoring window. Bounded: the scorer reads at most 500. */
    public List<AccountSignal> recentForAccount(UUID userId, Instant since) {
        return jdbc.query("""
                        SELECT signal_type, score, occurrences, status
                          FROM security_signal
                         WHERE subject_id = ? AND last_seen_at >= ?
                         ORDER BY last_seen_at DESC
                         LIMIT 500
                        """,
                (rs, i) -> new AccountSignal(rs.getString(1), rs.getDouble(2), rs.getInt(3), rs.getString(4)),
                userId, Timestamp.from(since));
    }

    /** Whether a signal of this type has been recorded against this subject hash since {@code since}. */
    public boolean seenForKey(String type, byte[] subjectHash, Instant since) {
        Boolean found = jdbc.queryForObject("""
                        SELECT EXISTS (SELECT 1 FROM security_signal
                                        WHERE signal_type = ? AND subject_hash = ? AND last_seen_at >= ?)
                        """, Boolean.class, type, subjectHash, Timestamp.from(since));
        return Boolean.TRUE.equals(found);
    }

    /** The distinct signal types recorded against one account since {@code since}. */
    public List<String> typesForAccountSince(UUID userId, Instant since) {
        return jdbc.queryForList("""
                        SELECT DISTINCT signal_type FROM security_signal
                         WHERE subject_id = ? AND last_seen_at >= ?
                        """, String.class, userId, Timestamp.from(since));
    }

    /** Distinct ACCOUNT_SECURITY_CHANGE kinds recorded for an account since {@code since}. */
    public List<String> securityChangeKindsSince(UUID userId, Instant since) {
        return jdbc.queryForList("""
                        SELECT DISTINCT detail ->> 'kind' FROM security_signal
                         WHERE subject_id = ? AND signal_type = 'ACCOUNT_SECURITY_CHANGE' AND last_seen_at >= ?
                           AND detail ->> 'kind' IS NOT NULL
                        """, String.class, userId, Timestamp.from(since));
    }

    public List<SignalRow> list(Filter filter, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, signal_type, subject_type, subject_id, score, detector, detail, occurrences, status,
                       triaged_by, triaged_at, triage_note, first_seen_at, last_seen_at
                  FROM security_signal
                 WHERE 1 = 1
                """);
        List<Object> args = new ArrayList<>();
        if (filter.types() != null && !filter.types().isEmpty()) {
            sql.append(" AND signal_type IN (");
            for (int i = 0; i < filter.types().size(); i++) {
                sql.append(i == 0 ? "?" : ", ?");
                args.add(filter.types().get(i));
            }
            sql.append(')');
        }
        if (filter.status() != null) {
            sql.append(" AND status = ?");
            args.add(filter.status());
        }
        if (filter.subjectUserId() != null) {
            sql.append(" AND subject_id = ?");
            args.add(filter.subjectUserId());
        }
        if (filter.detector() != null) {
            sql.append(" AND detector = ?");
            args.add(filter.detector());
        }
        if (filter.since() != null) {
            sql.append(" AND last_seen_at >= ?");
            args.add(Timestamp.from(filter.since()));
        }
        if (filter.minScore() != null) {
            sql.append(" AND score >= ?");
            args.add(filter.minScore().floatValue());
        }
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', last_seen_at), id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', last_seen_at) DESC, id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), rowMapper(), args.toArray());
    }

    public Optional<SignalRow> find(UUID id) {
        return jdbc.query("""
                        SELECT id, signal_type, subject_type, subject_id, score, detector, detail, occurrences,
                               status, triaged_by, triaged_at, triage_note, first_seen_at, last_seen_at
                          FROM security_signal WHERE id = ?
                        """, rowMapper(), id).stream().findFirst();
    }

    /** Staff triage reads the current decision under the same row lock as the outcome update. */
    public Optional<SignalRow> findForUpdate(UUID id) {
        return jdbc.query("""
                        SELECT id, signal_type, subject_type, subject_id, score, detector, detail, occurrences,
                               status, triaged_by, triaged_at, triage_note, first_seen_at, last_seen_at
                          FROM security_signal WHERE id = ? FOR UPDATE
                        """, rowMapper(), id).stream().findFirst();
    }

    /** Sets a triage outcome. Returns false when the row does not exist. */
    public boolean triage(UUID id, String status, UUID actorId, String note, Instant now) {
        return jdbc.update("""
                        UPDATE security_signal
                           SET status = ?, triaged_by = ?, triaged_at = ?, triage_note = ?
                         WHERE id = ?
                        """, status, actorId, Timestamp.from(now), note, id) == 1;
    }

    /** Counts and occurrence totals per type since {@code since}, for the summary tiles. */
    public List<TypeSummary> summarise(List<String> types, Instant since) {
        StringBuilder in = new StringBuilder();
        for (int i = 0; i < types.size(); i++) {
            in.append(i == 0 ? "?" : ", ?");
        }
        List<Object> args = new ArrayList<>(types);
        args.add(Timestamp.from(since));
        return jdbc.query("""
                        SELECT signal_type,
                               count(*),
                               coalesce(sum(occurrences), 0),
                               count(DISTINCT subject_id),
                               count(*) FILTER (WHERE status = 'OPEN'),
                               max(last_seen_at)
                          FROM security_signal
                         WHERE signal_type IN (%s) AND last_seen_at >= ?
                         GROUP BY signal_type
                        """.formatted(in),
                (rs, i) -> new TypeSummary(rs.getString(1), rs.getLong(2), rs.getLong(3), rs.getLong(4),
                        rs.getLong(5), toInstant(rs.getTimestamp(6))),
                args.toArray());
    }

    /** Accounts with the most signals of these types since {@code since}. */
    public List<TopSubject> topSubjects(List<String> types, Instant since, int limit) {
        StringBuilder in = new StringBuilder();
        for (int i = 0; i < types.size(); i++) {
            in.append(i == 0 ? "?" : ", ?");
        }
        List<Object> args = new ArrayList<>(types);
        args.add(Timestamp.from(since));
        args.add(limit);
        return jdbc.query("""
                        SELECT subject_id, count(*), coalesce(sum(occurrences), 0), max(last_seen_at)
                          FROM security_signal
                         WHERE signal_type IN (%s) AND last_seen_at >= ? AND subject_id IS NOT NULL
                         GROUP BY subject_id
                         ORDER BY coalesce(sum(occurrences), 0) DESC, subject_id
                         LIMIT ?
                        """.formatted(in),
                (rs, i) -> new TopSubject(rs.getObject(1, UUID.class), rs.getLong(2), rs.getLong(3),
                        toInstant(rs.getTimestamp(4))),
                args.toArray());
    }

    /** Deletes signals past their expiry. Returns rows removed. */
    public int purgeExpired(Instant now) {
        return jdbc.update("DELETE FROM security_signal WHERE expires_at IS NOT NULL AND expires_at < ?",
                Timestamp.from(now));
    }

    private RowMapper<SignalRow> rowMapper() {
        return (rs, i) -> new SignalRow(
                rs.getObject("id", UUID.class),
                rs.getString("signal_type"),
                rs.getString("subject_type"),
                rs.getObject("subject_id", UUID.class),
                rs.getDouble("score"),
                rs.getString("detector"),
                fromJson(rs.getString("detail")),
                rs.getInt("occurrences"),
                rs.getString("status"),
                rs.getObject("triaged_by", UUID.class),
                toInstant(rs.getTimestamp("triaged_at")),
                rs.getString("triage_note"),
                toInstant(rs.getTimestamp("first_seen_at")),
                toInstant(rs.getTimestamp("last_seen_at")));
    }

    private String toJson(Map<String, String> detail) {
        try {
            return json.writeValueAsString(detail == null ? Map.of() : detail);
        } catch (JsonProcessingException e) {
            return "{}";
        }
    }

    private Map<String, String> fromJson(String raw) {
        if (raw == null || raw.isBlank()) {
            return Map.of();
        }
        try {
            return json.readValue(raw, DETAIL);
        } catch (JsonProcessingException e) {
            return Map.of();
        }
    }

    private static Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }

    // ------------------------------------------------------------------ types

    public record AccountSignal(String type, double score, int occurrences, String status) {
    }

    public record Filter(List<String> types, String status, UUID subjectUserId, String detector, Instant since,
                         Double minScore) {
    }

    public record SignalRow(UUID id, String type, String subjectType, UUID subjectUserId, double score,
                            String detector, Map<String, String> detail, int occurrences, String status,
                            UUID triagedBy, Instant triagedAt, String triageNote, Instant firstSeenAt,
                            Instant lastSeenAt) {
    }

    public record TypeSummary(String type, long signals, long occurrences, long accounts, long open,
                              Instant lastSeenAt) {
    }

    public record TopSubject(UUID userId, long signals, long occurrences, Instant lastSeenAt) {
    }
}
