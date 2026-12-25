package com.nexora.admin.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * JDBC access to {@code security_approval}, the two-person approval requests.
 *
 * <p>Owned by {@code admin} rather than {@code security} despite the prefix: the actions it gates (role grants, bans)
 * are admin's, and {@code security} already depends on {@code admin}, so the reverse import would be a cycle. The
 * table was created in V1008 with the one invariant that matters — {@code approver_id IS DISTINCT FROM requester_id}
 * — which the database enforces whatever this code does.
 */
@Component
public class ApprovalStore {

    /** Separate advisory lock class ('NXAP') for creation of an approval. */
    private static final int REQUEST_LOCK_CLASS = 0x4E584150;

    private static final String COLUMNS = "id, request_id, scope, action, target_user_id, payload::text AS payload, "
            + "requester_id, approver_id, justification, status, created_at, expires_at, decided_at, decision_note, "
            + "executed_at";

    private final JdbcTemplate jdbc;

    public ApprovalStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(UUID id, UUID requestId, String scope, String action, UUID targetUserId, String payloadJson,
                       UUID requesterId, String justification, Instant now, Instant expiresAt) {
        jdbc.update("""
                INSERT INTO security_approval
                    (id, request_id, scope, action, target_user_id, payload, requester_id, justification, status,
                     created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?::jsonb, ?, ?, 'PENDING', ?, ?)
                """, id, requestId, scope, action, targetUserId, payloadJson, requesterId, justification,
                Timestamp.from(now), Timestamp.from(expiresAt));
    }

    public Optional<Row> findForUpdate(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM security_approval WHERE id = ? FOR UPDATE", mapper(), id)
                .stream().findFirst();
    }

    public Optional<Row> find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM security_approval WHERE id = ?", mapper(), id)
                .stream().findFirst();
    }

    /**
     * Serializes check-and-create for precisely the canonical target and action scope. Hash collisions only
     * serialize unrelated requests: the following existence query still compares the full UUID and scope.
     * A transaction is mandatory, since a transaction-scoped lock outside one is released immediately.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void lockPendingTarget(UUID targetUserId, String scope) {
        jdbc.query("SELECT pg_advisory_xact_lock(?, hashtext(?))",
                (ResultSetExtractor<Void>) rs -> null, REQUEST_LOCK_CLASS, targetUserId.toString() + ":" + scope);
    }

    public boolean pendingExists(UUID targetUserId, String scope, Instant now) {
        Boolean exists = jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM security_approval
                                WHERE target_user_id = ? AND scope = ? AND status = 'PENDING' AND expires_at > ?)
                """, Boolean.class, targetUserId, scope, Timestamp.from(now));
        return Boolean.TRUE.equals(exists);
    }

    public void decide(UUID id, String status, UUID approverId, String note, Instant now) {
        jdbc.update("""
                UPDATE security_approval
                   SET status = ?, approver_id = ?, decided_at = ?, decision_note = ?,
                       granted_at = CASE WHEN ? = 'APPROVED' THEN ? ELSE granted_at END
                 WHERE id = ? AND status = 'PENDING'
                """, status, approverId, Timestamp.from(now), note, status, Timestamp.from(now), id);
    }

    public void markExecuted(UUID id, Instant now) {
        jdbc.update("UPDATE security_approval SET executed_at = ? WHERE id = ?", Timestamp.from(now), id);
    }

    public int expireLapsed(Instant now) {
        return jdbc.update("UPDATE security_approval SET status = 'EXPIRED' WHERE status = 'PENDING' AND expires_at <= ?",
                Timestamp.from(now));
    }

    public List<Row> list(String status, UUID targetUserId, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT " + COLUMNS + " FROM security_approval WHERE action <> 'UNKNOWN'");
        List<Object> args = new ArrayList<>();
        if (status != null) {
            sql.append(" AND status = ?");
            args.add(status);
        }
        if (targetUserId != null) {
            sql.append(" AND target_user_id = ?");
            args.add(targetUserId);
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

    private static RowMapper<Row> mapper() {
        return (rs, i) -> new Row(rs.getObject("id", UUID.class), rs.getObject("request_id", UUID.class),
                rs.getString("scope"), rs.getString("action"), rs.getObject("target_user_id", UUID.class),
                rs.getString("payload"), rs.getObject("requester_id", UUID.class),
                rs.getObject("approver_id", UUID.class), rs.getString("justification"), rs.getString("status"),
                rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("expires_at").toInstant(),
                rs.getTimestamp("decided_at") == null ? null : rs.getTimestamp("decided_at").toInstant(),
                rs.getString("decision_note"),
                rs.getTimestamp("executed_at") == null ? null : rs.getTimestamp("executed_at").toInstant());
    }

    public record Row(UUID id, UUID requestId, String scope, String action, UUID targetUserId, String payloadJson,
                      UUID requesterId, UUID approverId, String justification, String status, Instant createdAt,
                      Instant expiresAt, Instant decidedAt, String decisionNote, Instant executedAt) {
    }
}
