package com.nexora.moderation.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * The filtered, keyset-paged reads the staff console needs and the repositories' derived queries cannot express:
 * the case list, the report browser, the decision list, and case notes.
 *
 * <h2>Every list carries the reviewer's two exclusions in the predicate</h2>
 * {@code deniedQueues} (the specialist queues the reviewer's roles do not admit) and {@code excludedReasons} (their
 * wellbeing opt-outs) are applied in SQL, never after the fetch — the same rule as {@code CaseRepository.claimNext}:
 * a row that is read and then dropped has still been read, and an opt-out that only hides a title is not one. Both
 * collections always carry a sentinel, because an empty {@code ANY (?)} array is valid but an empty caller-side set
 * is the kind of thing that later becomes an {@code IN ()}.
 *
 * <h2>Full-precision keyset</h2>
 * Cursors carry the row's {@code created_at} as returned by <em>this</em> query ({@link Keyed#at()}), at the
 * database's microsecond precision, and the predicate compares {@code (created_at, id)} directly. The earlier
 * version truncated to milliseconds on both sides, which is correct but defeats the {@code (created_at DESC, id
 * DESC)} indexes; carrying the exact value keeps the scan on the index.
 */
@Component
public class ModerationQueryStore {

    /** The case statuses that count as "open" for lookups and idempotency. */
    public static final List<String> OPEN_STATUSES = List.of("OPEN", "IN_REVIEW", "REOPENED");

    /**
     * Claim order, as {@code CaseRepository.claimNext} and {@code peekQueue} spell it in JPQL and
     * {@code moderation_case_claim_rank_idx} (V1076) indexes it: escalation rank first ({@code IMMEDIATE} = 0),
     * then priority, SLA deadline, age, and the id tiebreak. Never {@code escalation_flag DESC}: the flag is text and
     * {@code 'NONE' > 'IMMEDIATE'}.
     */
    static final String CLAIM_ORDER =
            "c.escalation_rank ASC, c.priority_score DESC, c.sla_deadline ASC, c.created_at ASC, c.id ASC";

    private final JdbcTemplate jdbc;

    public ModerationQueryStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * A case keeps its original reason even when another report adds a more sensitive reason.
     * Exclude the whole case before selecting metadata, including for a withdrawn secondary
     * report whose text remains visible in the case. The parameter is a reviewer preference set,
     * never a collected list of reasons or reporters exposed to the caller.
     */
    private static void appendReportCategoryExclusion(StringBuilder sql, List<Object> args,
                                                       Collection<String> excludedReasons) {
        // The only sentinel means there is no active preference; avoid an unnecessary subquery.
        if (excludedReasons.size() == 1 && excludedReasons.contains("__NONE__")) return;
        sql.append(" AND NOT EXISTS (SELECT 1 FROM moderation_report opted_report"
                + " WHERE opted_report.case_id = c.id AND opted_report.reason = ANY (?))");
        args.add(excludedReasons.toArray(String[]::new));
    }

    // ------------------------------------------------------------------ cases

    /** Cases newest first, as ids with their sort key. */
    public List<Keyed> cases(Collection<String> deniedQueues, Collection<String> excludedReasons, CaseFilter filter,
                             Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT c.id, c.created_at FROM moderation_case c"
                + " WHERE NOT (c.queue_name = ANY (?)) AND NOT (c.reason = ANY (?))");
        List<Object> args = new ArrayList<>();
        args.add(deniedQueues.toArray(String[]::new));
        args.add(excludedReasons.toArray(String[]::new));
        appendReportCategoryExclusion(sql, args, excludedReasons);
        appendFilter(sql, args, filter);
        appendKeyset(sql, args, "c", cursorAt, cursorId);
        sql.append(" ORDER BY c.created_at DESC, c.id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), ModerationQueryStore::keyed, args.toArray());
    }

    /**
     * One queue in claim order (the order {@code CaseRepository.peekQueue} uses), paged by offset.
     *
     * <p>Offset rather than keyset on purpose: claim order is four keys in mixed directions over a set that changes
     * as people claim from it, so a keyset cursor would be no more stable than an offset and far harder to read.
     * The offset travels inside a signed cursor, so it cannot be forged into a scan.
     */
    public List<UUID> queuePage(String queue, UUID reviewerId, Collection<String> excludedReasons, CaseFilter filter, int offset,
                                int fetch) {
        StringBuilder sql = new StringBuilder("SELECT c.id FROM moderation_case c WHERE c.queue_name = ?"
                + " AND c.status IN ('OPEN', 'REOPENED') AND NOT (c.reason = ANY (?))"
                + " AND (c.subject_user_id IS NULL OR c.subject_user_id <> ?)"
                + " AND NOT EXISTS (SELECT 1 FROM moderation_report r"
                + " WHERE r.case_id = c.id AND r.reporter_id = ?)");
        List<Object> args = new ArrayList<>();
        args.add(queue);
        args.add(excludedReasons.toArray(String[]::new));
        args.add(reviewerId);
        args.add(reviewerId);
        appendReportCategoryExclusion(sql, args, excludedReasons);
        appendFilter(sql, args, filter);
        sql.append(" ORDER BY ").append(CLAIM_ORDER).append(" OFFSET ? LIMIT ?");
        args.add(Math.max(0, offset));
        args.add(fetch);
        return jdbc.queryForList(sql.toString(), UUID.class, args.toArray());
    }

    /**
     * One queue's claimable cases in claim order, filtered and keyset-paged.
     *
     * <p>The order is exactly {@code CaseRepository.peekQueue}'s and {@code claimNext}'s — {@link #CLAIM_ORDER} — so
     * what a peek shows first is what a claim would hand over. The same subject/reporter conflict predicate
     * applies here, before paging, so an ineligible case never consumes a page slot. Mixed directions are paged with one row comparison
     * over ascending equivalents: the generated {@code escalation_rank} ({@code IMMEDIATE} 0, {@code NONE} 1; V1076),
     * the negated score, and the rest as stored. Each row carries its own keys at the database's precision, as
     * {@link #cases} does.
     *
     * <p>Unlike {@link #queuePage}, which carries an offset, a keyset page is stable while colleagues claim from the
     * queue: a claimed case disappears without shifting everything behind it by one.
     */
    public List<QueueKeyed> queueCases(String queue, UUID reviewerId, Collection<String> excludedReasons, QueueCriteria criteria,
                                       QueueKeyed after, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT c.id, c.escalation_rank, c.priority_score, c.sla_deadline,"
                + " c.created_at FROM moderation_case c WHERE c.queue_name = ?"
                + " AND c.status IN ('OPEN', 'REOPENED') AND NOT (c.reason = ANY (?))"
                + " AND (c.subject_user_id IS NULL OR c.subject_user_id <> ?)"
                + " AND NOT EXISTS (SELECT 1 FROM moderation_report r"
                + " WHERE r.case_id = c.id AND r.reporter_id = ?)");
        List<Object> args = new ArrayList<>();
        args.add(queue);
        args.add(excludedReasons.toArray(String[]::new));
        args.add(reviewerId);
        args.add(reviewerId);
        appendReportCategoryExclusion(sql, args, excludedReasons);
        if (criteria != null) {
            appendFilter(sql, args, new CaseFilter(null, criteria.reason(), null, criteria.minSeverity(),
                    criteria.targetType(), null, criteria.overdue() ? Boolean.TRUE : null,
                    criteria.escalated() ? Boolean.TRUE : null));
            if (criteria.country() != null) {
                sql.append(" AND c.subject_country = ?");
                args.add(criteria.country());
            }
            if (criteria.language() != null) {
                sql.append(" AND c.subject_language = ?");
                args.add(criteria.language());
            }
        }
        if (after != null) {
            sql.append(" AND (c.escalation_rank, -c.priority_score, c.sla_deadline, c.created_at, c.id)"
                    + " > (?, ?, ?, ?, ?)");
            args.add(after.escalationRank());
            args.add(-after.priorityScore());
            args.add(Timestamp.from(after.slaDeadline()));
            args.add(Timestamp.from(after.createdAt()));
            args.add(after.id());
        }
        sql.append(" ORDER BY ").append(CLAIM_ORDER).append(" LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), (rs, i) -> new QueueKeyed(
                rs.getObject("id", UUID.class),
                rs.getInt("escalation_rank"),
                rs.getInt("priority_score"),
                rs.getTimestamp("sla_deadline").toInstant(),
                rs.getTimestamp("created_at").toInstant()), args.toArray());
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
        if (f.statuses() != null && !f.statuses().isEmpty()) {
            sql.append(" AND c.status = ANY (?)");
            args.add(f.statuses().toArray(String[]::new));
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
        if (f.targetId() != null) {
            sql.append(" AND c.target_id = ?");
            args.add(f.targetId());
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

    // ------------------------------------------------------------------ reports

    /**
     * Reports newest first, joined to their case for its status and for the reviewer's exclusions.
     *
     * <p>The reporter id is not selected. {@code CaseService.detail} withholds it from reviewers and
     * {@code RBAC_MATRIX.md} puts it behind {@code reports:reporter:identity:read:case}; a column that is never read
     * cannot leak through a later change to the view. {@code detail} (the reporter's own words) is not selected
     * either: the browser is a metadata surface, and the words are on the case, behind the case read.
     *
     * <p>Both reasons are excluded — the report's and the case's — because a case keeps its first reason while its
     * reports carry their own, and an opted-out reviewer must not see either.
     */
    public List<ReportRow> reports(Collection<String> deniedQueues, Collection<String> excludedReasons,
                                   ReportFilter f, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("""
                SELECT r.id, r.reason, r.target_type, r.target_id, r.target_user_id, r.case_id, r.withdrawn_at,
                       r.created_at, c.status
                  FROM moderation_report r
                  JOIN moderation_case c ON c.id = r.case_id
                 WHERE NOT (c.queue_name = ANY (?)) AND NOT (c.reason = ANY (?)) AND NOT (r.reason = ANY (?))
                """);
        List<Object> args = new ArrayList<>();
        args.add(deniedQueues.toArray(String[]::new));
        String[] excluded = excludedReasons.toArray(String[]::new);
        args.add(excluded);
        args.add(excluded);
        appendReportCategoryExclusion(sql, args, excludedReasons);
        if (f.withdrawn() != null) {
            sql.append(f.withdrawn() ? " AND r.withdrawn_at IS NOT NULL" : " AND r.withdrawn_at IS NULL");
        }
        if (f.caseStatus() != null) {
            sql.append(" AND c.status = ?");
            args.add(f.caseStatus());
        }
        if (f.reason() != null) {
            sql.append(" AND r.reason = ?");
            args.add(f.reason());
        }
        if (f.targetType() != null) {
            sql.append(" AND r.target_type = ?");
            args.add(f.targetType());
        }
        if (f.subjectUserId() != null) {
            sql.append(" AND r.target_user_id = ?");
            args.add(f.subjectUserId());
        }
        appendKeyset(sql, args, "r", cursorAt, cursorId);
        sql.append(" ORDER BY r.created_at DESC, r.id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), (rs, i) -> new ReportRow(
                rs.getObject("id", UUID.class),
                rs.getString("reason"),
                rs.getString("target_type"),
                rs.getObject("target_id", UUID.class),
                rs.getObject("target_user_id", UUID.class),
                rs.getObject("case_id", UUID.class),
                instant(rs, "withdrawn_at"),
                instant(rs, "created_at"),
                rs.getString("status")), args.toArray());
    }

    // ------------------------------------------------------------------ decisions

    /**
     * Decisions newest first, with the case's reason and the appeal's state.
     *
     * <p>The appeal is a {@code LEFT JOIN} on a unique key ({@code moderation_appeal_decision_unique}), so it adds
     * at most one row per decision and costs one index probe. The rationale is not selected: it is staff prose about
     * a user, kept on the decision row for the case view, and it has no business in a list.
     */
    public List<DecisionRow> decisions(Collection<String> deniedQueues, Collection<String> excludedReasons,
                                       DecisionFilter f, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("""
                SELECT d.id, d.case_id, d.action, d.subject_user_id, d.decided_by, d.policy_rule, d.policy_version,
                       d.created_at, d.reversed_at, d.confirmed_at, d.community_enforcement_version, c.reason AS case_reason,
                       a.id AS appeal_id, a.status AS appeal_status, a.outcome AS appeal_outcome
                  FROM moderation_decision d
                  JOIN moderation_case c ON c.id = d.case_id
                  LEFT JOIN moderation_appeal a ON a.decision_id = d.id
                 WHERE NOT (c.queue_name = ANY (?)) AND NOT (c.reason = ANY (?))
                """);
        List<Object> args = new ArrayList<>();
        args.add(deniedQueues.toArray(String[]::new));
        args.add(excludedReasons.toArray(String[]::new));
        appendReportCategoryExclusion(sql, args, excludedReasons);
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
        if (f.since() != null) {
            sql.append(" AND d.created_at >= ?");
            args.add(Timestamp.from(f.since()));
        }
        if (f.until() != null) {
            sql.append(" AND d.created_at < ?");
            args.add(Timestamp.from(f.until()));
        }
        appendKeyset(sql, args, "d", cursorAt, cursorId);
        sql.append(" ORDER BY d.created_at DESC, d.id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), (rs, i) -> new DecisionRow(
                rs.getObject("id", UUID.class),
                rs.getObject("case_id", UUID.class),
                rs.getString("action"),
                rs.getObject("subject_user_id", UUID.class),
                rs.getObject("decided_by", UUID.class),
                rs.getString("policy_rule"),
                rs.getInt("policy_version"),
                rs.getString("case_reason"),
                instant(rs, "created_at"),
                instant(rs, "reversed_at"),
                instant(rs, "confirmed_at"),
                rs.getObject("community_enforcement_version", Short.class),
                rs.getObject("appeal_id", UUID.class),
                rs.getString("appeal_status"),
                rs.getString("appeal_outcome")), args.toArray());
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

    /**
     * One case's notes oldest first, keyset-paged on {@code (created_at, id)} ({@code V1066}'s index).
     *
     * <p>Oldest first because notes are read as a conversation: the note that says "checked with the reporter,
     * see below" must come before the one it points at.
     */
    public List<NoteRow> notesPage(UUID caseId, Instant afterAt, UUID afterId, int fetch) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, author_id, kind, body, from_queue, to_queue, created_at
                  FROM moderation_case_note WHERE case_id = ?
                """);
        List<Object> args = new ArrayList<>();
        args.add(caseId);
        if (afterAt != null && afterId != null) {
            sql.append(" AND (created_at, id) > (?, ?)");
            args.add(Timestamp.from(afterAt));
            args.add(afterId);
        }
        sql.append(" ORDER BY created_at, id LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), (rs, i) -> new NoteRow(rs.getObject(1, UUID.class),
                rs.getObject(2, UUID.class), rs.getString(3), rs.getString(4), rs.getString(5), rs.getString(6),
                rs.getTimestamp(7).toInstant()), args.toArray());
    }

    // ------------------------------------------------------------------ plumbing

    private static void appendKeyset(StringBuilder sql, List<Object> args, String alias, Instant cursorAt,
                                     UUID cursorId) {
        if (cursorAt != null && cursorId != null) {
            sql.append(" AND (").append(alias).append(".created_at, ").append(alias).append(".id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
    }

    private static Keyed keyed(ResultSet rs, int row) throws SQLException {
        return new Keyed(rs.getObject(1, UUID.class), rs.getTimestamp(2).toInstant());
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        Timestamp value = rs.getTimestamp(column);
        return value == null ? null : value.toInstant();
    }

    // ------------------------------------------------------------------ types

    /** An id with the exact sort key the next page's predicate compares against. */
    public record Keyed(UUID id, Instant at) {
    }

    /**
     * @param statuses case statuses to include; null or empty for all
     */
    public record CaseFilter(List<String> statuses, String reason, UUID subjectUserId, Integer minSeverity,
                             String targetType, UUID targetId, Boolean overdue, Boolean escalated) {

        public static CaseFilter forTarget(String targetType, UUID targetId, List<String> statuses) {
            return new CaseFilter(statuses, null, null, null, targetType, targetId, null, null);
        }
    }

    /**
     * @param withdrawn     true for withdrawn reports only, false for live reports only, null for both
     * @param caseStatus    the linked case's status, or null
     * @param subjectUserId reports against this account ({@code target_user_id}), or null
     */
    public record ReportFilter(Boolean withdrawn, String caseStatus, String reason, String targetType,
                               UUID subjectUserId) {

        /** The shape before the subject filter. */
        public ReportFilter(Boolean withdrawn, String caseStatus, String reason, String targetType) {
            this(withdrawn, caseStatus, reason, targetType, null);
        }
    }

    /**
     * The queue peek's filters, already validated ({@code QueueFilter}).
     *
     * @param country  ISO-3166 alpha-2, compared with {@code subject_country}
     * @param language primary language subtag, compared with {@code subject_language}
     */
    public record QueueCriteria(Integer minSeverity, String reason, String targetType, String country,
                                String language, boolean overdue, boolean escalated) {
    }

    /** A queue row with the claim-order keys the next page's predicate compares against. */
    public record QueueKeyed(UUID id, int escalationRank, int priorityScore, Instant slaDeadline,
                             Instant createdAt) {
    }

    public record DecisionFilter(UUID caseId, UUID subjectUserId, UUID decidedBy, String action, Instant since,
                                 Instant until) {
    }

    /** One report, without the reporter and without the reporter's words. */
    public record ReportRow(UUID id, String reason, String targetType, UUID targetId, UUID targetUserId,
                            UUID caseId, Instant withdrawnAt, Instant createdAt, String caseStatus) {
    }

    public record DecisionRow(UUID id, UUID caseId, String action, UUID subjectUserId, UUID decidedBy,
                              String policyRule, int policyVersion, String caseReason, Instant createdAt,
                              Instant reversedAt, Instant confirmedAt, Short communityEnforcementVersion, UUID appealId, String appealStatus,
                              String appealOutcome) {
    }

    public record NoteRow(UUID id, UUID authorId, String kind, String body, String fromQueue, String toQueue,
                          Instant createdAt) {
    }
}
