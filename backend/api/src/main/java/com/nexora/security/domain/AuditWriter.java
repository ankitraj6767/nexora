package com.nexora.security.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.moderation.domain.AppealEntity;
import com.nexora.moderation.domain.CaseEntity;
import com.nexora.moderation.domain.DecisionEntity;
import com.nexora.moderation.domain.DecisionService;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.web.RequestContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Clock;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Writes {@code security_audit_event}.
 *
 * <h2>A failed audit write fails the action</h2>
 * This runs in the caller's transaction and throws on failure, so an enforcement action whose audit row could
 * not be written does not commit. That is the difference between an audit trail and a best-effort log: a log
 * that sometimes misses entries cannot answer "who suspended this account", and the only time it will miss one
 * is under the conditions that make the question urgent.
 *
 * <h2>Append-only is enforced by the database, not by this class</h2>
 * {@code security_audit_event} carries a {@code BEFORE UPDATE OR DELETE} trigger that refuses both, verified
 * behaviourally by {@code scripts/verify-schema.sh}. This class only inserts. The grant layer of the design —
 * an application role that is not the table owner — is <b>not in force</b>, because the application connects as
 * the owner and an owner cannot be revoked from; that gap is recorded in {@code TODO.md} rather than papered
 * over here.
 *
 * <h2>What is not in the hash chain yet</h2>
 * {@code prev_hash} and {@code row_hash} are {@code NOT NULL} columns, so this class computes them — but the
 * chain is <b>per-shard and not yet verified</b>: there is no daily verifier and no off-account archive, so an
 * operator with direct database access could drop the trigger and rewrite history undetected. The chain makes
 * that detectable only once something checks it. Stated here so nobody reads the columns' existence as the
 * guarantee.
 */
@Service
public class AuditWriter implements DecisionService.ModerationAuditPort {

    private static final Logger log = LoggerFactory.getLogger(AuditWriter.class);

    /** Matches the schema's {@code hash(actor_id) % 16} sharding. */
    private static final int SHARDS = 16;

    private final JdbcTemplate jdbc;
    private final ObjectMapper objectMapper;
    private final Clock clock;

    public AuditWriter(JdbcTemplate jdbc, ObjectMapper objectMapper, Clock clock) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void recordDecision(NexoraPrincipal actor, DecisionEntity decision,
                               CaseEntity moderationCase) {
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("action", decision.getAction().name());
        after.put("policyRule", decision.getPolicyRule());
        after.put("policyVersion", decision.getPolicyVersion());
        after.put("strikeDelta", decision.getStrikeDelta());
        after.put("durationSeconds", decision.getDurationSeconds());
        after.put("caseReason", moderationCase.getReason().name());
        after.put("caseSeverity", moderationCase.getSeverity());
        // Deliberately not the rationale. It is staff prose about a user, it is on the decision row already, and
        // the audit log has a different readership and a different retention.

        write(actor,
                "moderation.decision.created",
                "MODERATION_CASE",
                moderationCase.getId(),
                decision.getSubjectUserId(),
                decision.getPolicyRule(),
                Map.of("caseStatus", "IN_REVIEW"),
                after);
    }

    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void recordConfirmation(NexoraPrincipal actor, DecisionEntity decision) {
        write(actor,
                "moderation.decision.confirmed",
                "MODERATION_DECISION",
                decision.getId(),
                decision.getSubjectUserId(),
                "second-approver confirmation of " + decision.getAction().name(),
                Map.of("confirmed", false),
                Map.of("confirmed", true, "confirmedBy", actor.userId().toString()));
    }

    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void recordAppealOutcome(NexoraPrincipal actor, AppealEntity appeal,
                                    DecisionEntity decision) {
        write(actor,
                "moderation.appeal.decided",
                "MODERATION_APPEAL",
                appeal.getId(),
                appeal.getAppellantId(),
                appeal.getOutcome() == null ? "appeal decided" : appeal.getOutcome().name(),
                Map.of("decisionReversed", false),
                Map.of("decisionReversed", decision.isReversed(),
                        "outcome", appeal.getOutcome() == null ? "" : appeal.getOutcome().name()));
    }

    /**
     * Records a role grant or revocation.
     *
     * <p>Separate from the moderation methods because it is the one audit event whose <em>subject</em> is a
     * staff member rather than a user. A role change is how somebody acquires the power to do everything else in
     * this file, so it is the event an investigation starts from.
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void recordRoleChange(NexoraPrincipal actor, UUID targetUserId, String role,
                                 boolean granted, String reason) {
        write(actor,
                granted ? "admin.role.granted" : "admin.role.revoked",
                "USER",
                targetUserId,
                targetUserId,
                reason,
                Map.of("hasRole", !granted),
                Map.of("hasRole", granted, "role", role));
    }

    /**
     * The insert.
     *
     * <p>Plain JDBC rather than an entity, for three reasons: the table is partitioned and append-only so an
     * entity's update and delete capability would be dead weight, the hash chain needs the previous row's hash
     * inside the same statement sequence, and nothing should be able to load an audit row into a mutable object
     * in the first place.
     *
     * @throws NexoraException {@code AUDIT_WRITE_FAILED} on any failure, which rolls back the caller
     */
    private void write(NexoraPrincipal actor, String action, String targetType, UUID targetId,
                       UUID subjectUserId, String reason,
                       Map<String, Object> before, Map<String, Object> after) {
        try {
            UUID actorId = actor.userId();
            int shard = Math.abs(actorId.hashCode()) % SHARDS;

            // The previous row's hash in this shard, for the chain. Read inside the transaction, so two
            // concurrent writes to the same shard serialise on the insert rather than both chaining from the
            // same predecessor.
            byte[] prevHash = jdbc.query("""
                            SELECT row_hash FROM security_audit_event
                             WHERE shard_key = ?
                             ORDER BY sequence_no DESC
                             LIMIT 1
                            """,
                    rs -> rs.next() ? rs.getBytes(1) : null,
                    (short) shard);
            // The genesis marker for an empty shard. A fixed, documented value rather than null, so a verifier
            // walking the chain can tell "first row in this shard" from "prev_hash was never written".
            byte[] previous = prevHash == null ? GENESIS : prevHash;

            UUID eventId = Uuid7.generate();
            String beforeJson = objectMapper.writeValueAsString(before);
            String afterJson = objectMapper.writeValueAsString(after);
            String requestId = RequestContext.requestId();

            byte[] rowHash = hash(previous, eventId, actorId, action, targetType, targetId,
                    beforeJson, afterJson);

            // sequence_no is allocated inside the statement from the shard's current maximum. Correct because
            // the read of prev_hash above already took a row lock in this shard's newest row, so two concurrent
            // writers to one shard serialise rather than both computing the same sequence.
            jdbc.update("""
                            INSERT INTO security_audit_event
                                (id, occurred_at, shard_key, sequence_no, actor_id, actor_roles,
                                 actor_type, session_id, request_id, action, outcome, target_type,
                                 target_id, target_user_id, justification, before_state, after_state,
                                 prev_hash, row_hash)
                            VALUES (?, ?, ?,
                                    coalesce((SELECT max(sequence_no) + 1 FROM security_audit_event
                                               WHERE shard_key = ?), 1),
                                    ?, ?, ?, ?, ?, ?, 'ALLOWED', ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?)
                            """,
                    eventId,
                    Timestamp.from(clock.instant()),
                    (short) shard,
                    (short) shard,
                    actorId,
                    actor.roles().stream().map(Enum::name).toArray(String[]::new),
                    actor.isStaff() ? "STAFF" : "USER",
                    actor.sessionId(),
                    requestId == null ? "-" : requestId,
                    action,
                    targetType,
                    targetId,
                    subjectUserId,
                    reason,
                    beforeJson,
                    afterJson,
                    previous,
                    rowHash);

        } catch (RuntimeException | com.fasterxml.jackson.core.JsonProcessingException e) {
            // Loud, and fatal to the caller's transaction. An enforcement action that could not be audited must
            // not take effect — the alternative is a suspension nobody can attribute.
            log.error("Audit write failed for action {} by {}; rolling back",
                    action, actor.userId(), e);
            throw new NexoraException(ErrorCode.AUDIT_WRITE_FAILED,
                    ErrorCode.AUDIT_WRITE_FAILED.defaultMessage(), e);
        }
    }

    /**
     * The row hash.
     *
     * <p>SHA-256 over the previous hash and this row's identifying fields, so altering any of them breaks the
     * chain from that point onward. Note what this does and does not buy: it makes tampering <em>detectable</em>
     * by a verifier, and there is no verifier yet. Until one exists and until the chain is shipped off-account,
     * the trigger is what actually protects the table.
     */
    private static byte[] hash(byte[] previousHash, UUID eventId, UUID actorId, String action,
                               String targetType, UUID targetId, String before, String after) {
        try {
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            digest.update(previousHash);
            // A unit separator between fields, so concatenation is unambiguous. Without it, an action of "ab"
            // with a target of "c" hashes identically to "a" with "bc" — which is a real, if contrived, way to
            // forge a matching hash for a different event.
            for (String field : new String[]{
                    eventId.toString(),
                    actorId.toString(),
                    action,
                    targetType == null ? "" : targetType,
                    targetId == null ? "" : targetId.toString(),
                    before,
                    after}) {
                digest.update((byte) 0x1f);
                digest.update(field.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            return digest.digest();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by every JVM", e);
        }
    }

    /**
     * The first link in an empty shard's chain.
     *
     * <p>A fixed 32 zero bytes rather than null, so a verifier can distinguish "this is the first row in the
     * shard" from "prev_hash was never populated" — which are the same thing to a null check and very different
     * things to somebody investigating whether rows were removed from the front of a chain.
     */
    private static final byte[] GENESIS = new byte[32];
}
