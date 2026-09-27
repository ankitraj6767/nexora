package com.nexora.moderation.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * The filtered, paged reads the moderation console needs and the repositories' derived queries cannot express:
 * case lists with keyset cursors, the decision list, and case notes.
 *
 * <p>Every method returns ids (or small rows); the service loads entities and projects them through the same
 * summarisers the existing routes use, so a case looks identical wherever it is listed.
 */
@Component
public class ModerationQueryStore {

    private final JdbcTemplate jdbc;

    public ModerationQueryStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    // ------------------------------------------------------------------ cases

    /**
     * Cases newest first.
     *
     * @param queues          the queues the reviewer may read; never empty
     * @param excludedReasons wellbeing opt-outs, always including a sentinel
     */
    public List<UUID> cases(Collection<String> queues, Collection<String> excludedReasons, CaseFilter filter,
                            Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT c.id FROM moderation_case c WHERE c.queue_name = ANY (?)"
                + " AND NOT (c.reason = ANY (?))");
        List<Object> args = new ArrayList<>();
        args.add(queues.toArray(String[]::new));
        args.add(excludedReasons.toArray(String[]::new));
        appendFilter(sql, args, filter);
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', c.created_at), c.id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', c.created_at) DESC, c.id DESC LIMIT ?");
        args.add(fetch);
        return query(sql.toString(), args);
    }

    /**
     * One queue in claim order (the order {@code CaseRepository.peekQueue} uses), paged by offset.
     *
     * <p>Offset rather than keyset on purpose: claim order is four keys in mixed directions over a set that changes
     * as people claim from it, so a keyset cursor would be no more stable than an offset and far harder to read.
     * The offset travels inside a signed cursor, so it cannot be forged into a scan.
     */
    public List<UUID> queuePage(String queue, Collection<String> excludedReasons, CaseFilter filter, int offset,
                                int fetch) {
        StringBuilder sql = new StringBuilder("SELECT c.id FROM moderation_case c WHERE c.queue_name = ?"
                + " AND c.status IN ('OPEN', 'REOPENED') AND NOT (c.reason = ANY (?))");
        List<Object> args = new ArrayList<>();
        args.add(queue);
        args.add(excludedReasons.toArray(String[]::new));
        appendFilter(sql, args, filter);
        sql.append(" ORDER BY c.escalation_flag DESC, c.priority_score DESC, c.sla_deadline ASC, c.created_at ASC,"
                + " c.id ASC OFFSET ? LIMIT ?");
        args.add(Math.max(0, offset));
        args.add(fetch);
        return query(sql.toString(), args);
    }

    /** Which of these cases a reviewer escalated (an ESCALATION note exists). */
    public Set<UUID> escalatedByReviewer(Collection<UUID> caseIds) {
        if (caseIds.isEmpty()) {
            return Set.of();
        }
        return new HashSet<>(jdbc.queryForList(
                "SELECT DISTINCT case_id FROM moderation_case_note WHERE kind = 'ESCALATION' AND case_id = ANY (?)",
                UUID.class, (Object) caseIds.toArray(UUID[]::new)));
    }

    private static void appendFilter(StringBuilder sql, List<Object> args, CaseFilter f) {
        if (f == null) {
            return;
        }
        if (f.status() != null) {
            sql.append(" AND c.status = ?");
            args.add(f.status());
        }
        if (f.reason() != null) {
            sql.append(" AND c.reason = ?");
            args.add(f.reason());
        }
        if (f.subjectUserId() != null) {
            sql.append(" AND c.subject_user_id = ?");
            args.add(f.subjectUserId());
        }
        if (f.minSeverity() != null) {
            sql.append(" AND c.severity >= ?");
            args.add(f.minSeverity());
        }
        if (f.targetType() != null) {
            sql.append(" AND c.target_type = ?");
            args.add(f.targetType());
        }
        if (Boolean.TRUE.equals(f.overdue())) {
            sql.append(" AND c.sla_deadline < now() AND c.status IN ('OPEN', 'REOPENED', 'IN_REVIEW')");
        }
        if (f.escalated() != null) {
            String escalated = "(c.escalation_flag = 'IMMEDIATE' OR EXISTS (SELECT 1 FROM moderation_case_note n"
                    + " WHERE n.case_id = c.id AND n.kind = 'ESCALATION'))";
            sql.append(f.escalated() ? " AND " + escalated : " AND NOT " + escalated);
        }
    }

    // ------------------------------------------------------------------ decisions

    public List<UUID> decisions(DecisionFilter f, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT d.id FROM moderation_decision d WHERE 1 = 1");
        List<Object> args = new ArrayList<>();
        if (f.caseId() != null) {
            sql.append(" AND d.case_id = ?");
            args.add(f.caseId());
        }
        if (f.subjectUserId() != null) {
            sql.append(" AND d.subject_user_id = ?");
            args.add(f.subjectUserId());
        }
        if (f.decidedBy() != null) {
            sql.append(" AND d.decided_by = ?");
            args.add(f.decidedBy());
        }
        if (f.action() != null) {
            sql.append(" AND d.action = ?");
            args.add(f.action());
        }
        if (f.reversed() != null) {
            sql.append(f.reversed() ? " AND d.reversed_at IS NOT NULL" : " AND d.reversed_at IS NULL");
        }
        if (f.since() != null) {
            sql.append(" AND d.created_at >= ?");
            args.add(Timestamp.from(f.since()));
        }
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', d.created_at), d.id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', d.created_at) DESC, d.id DESC LIMIT ?");
        args.add(fetch);
        return query(sql.toString(), args);
    }

    // ------------------------------------------------------------------ notes

    public void insertNote(UUID id, UUID caseId, UUID authorId, String kind, String body, String fromQueue,
                           String toQueue, Instant now) {
        jdbc.update("""
                INSERT INTO moderation_case_note (id, case_id, author_id, kind, body, from_queue, to_queue, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, id, caseId, authorId, kind, body, fromQueue, toQueue, Timestamp.from(now));
    }

    public List<NoteRow> notes(UUID caseId, int limit) {
        return jdbc.query("""
                SELECT id, author_id, kind, body, from_queue, to_queue, created_at
                  FROM moderation_case_note WHERE case_id = ? ORDER BY created_at, id LIMIT ?
                """, (rs, i) -> new NoteRow(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class),
                rs.getString(3), rs.getString(4), rs.getString(5), rs.getString(6), rs.getTimestamp(7).toInstant()),
                caseId, limit);
    }

    private List<UUID> query(String sql, List<Object> args) {
        return jdbc.queryForList(sql, UUID.class, args.toArray());
    }

    // ------------------------------------------------------------------ types

    public record CaseFilter(String status, String reason, UUID subjectUserId, Integer minSeverity,
                             String targetType, Boolean overdue, Boolean escalated) {
    }

    public record DecisionFilter(UUID caseId, UUID subjectUserId, UUID decidedBy, String action, Boolean reversed,
                                 Instant since) {
    }

    public record NoteRow(UUID id, UUID authorId, String kind, String body, String fromQueue, String toQueue,
                          Instant createdAt) {
    }
}
