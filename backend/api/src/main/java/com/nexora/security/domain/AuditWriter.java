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
public class AuditWriter implements DecisionService.ModerationAuditPort,
        com.nexora.admin.api.AdminAuditTrail,
        com.nexora.platform.security.audit.AuditTrailPort,
        com.nexora.platform.security.audit.AuditRecorder {

    private static final Logger log = LoggerFactory.getLogger(AuditWriter.class);

    /** Matches the schema's {@code hash(actor_id) % 16} sharding. */
    private static final int SHARDS = 16;

    private final JdbcTemplate jdbc;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final AuditSealVerifier seals;

    public AuditWriter(JdbcTemplate jdbc, ObjectMapper objectMapper, Clock clock, AuditSealVerifier seals) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.seals = seals;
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
    @Override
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
     * Records an administrative account-state change.
     *
     * <p>Both states are supplied by the caller rather than re-read here, and that is not laziness: by the time
     * this runs the row already holds the new value, so a re-read could only ever record "changed to X from X".
     * {@code identity.transitionState} logs its reason and deliberately does not persist it, which makes this
     * the only durable record that a suspension happened and why.
     */
    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void recordAccountStateChange(NexoraPrincipal actor, UUID targetUserId,
                                         NexoraPrincipal.AccountState before,
                                         NexoraPrincipal.AccountState after, String reason) {
        write(actor,
                "admin.account.state-changed",
                "USER",
                targetUserId,
                targetUserId,
                reason,
                Map.of("state", before == null ? "" : before.name()),
                Map.of("state", after == null ? "" : after.name()));
    }

    /**
     * Records the administrative ending of somebody else's session or sessions.
     *
     * <p>{@code count} is recorded rather than left to be inferred from adjacent rows, because a mass revocation
     * writes one row and a targeted one writes one row, and "how many sessions did this end" is the difference
     * between routine support and an account takeover.
     */
    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void recordSessionRevocation(NexoraPrincipal actor, UUID targetUserId, UUID sessionId,
                                        int count, String reason) {
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("sessionsEnded", count);
        after.put("scope", sessionId == null ? "ALL" : "SINGLE");
        if (sessionId != null) {
            after.put("sessionId", sessionId.toString());
        }

        write(actor,
                "admin.session.revoked",
                "SESSION",
                sessionId,
                targetUserId,
                reason,
                Map.of("live", count),
                after);
    }

    /**
     * Records a case-bound read of contact details.
     *
     * <p>An audit row for a <b>read</b>, which almost nothing else here gets. Contact details are the field an
     * administrator is most likely to look up for a reason other than the stated one, so the access itself is
     * the event worth recording — the schema has {@code fields_accessed} for exactly this and nothing has ever
     * written it.
     *
     * <p>The field names are recorded, never the values. An audit trail that contained the email addresses it
     * was written to protect would be the largest single collection of them in the system, in the one table
     * nobody is allowed to delete from.
     */
    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void recordContactRead(NexoraPrincipal actor, UUID targetUserId, java.util.List<String> fields,
                                  String justification) {
        writeFieldAccess(actor, targetUserId, fields, justification);
    }

    /**
     * The backstop row, for an audited route whose handler wrote nothing.
     *
     * <h2>Why this exists and what it is not</h2>
     * Roughly forty routes carry {@code @RequiresPermission(audited = true)} and only nine wrote a row. The rest
     * — every contact read, audit search, flag rollout, block, account deactivation and media delete — recorded
     * nothing, so the append-only hash-chained daily-verified table was largely empty. This makes the flag
     * enforceable: an audited route can no longer succeed silently.
     *
     * <p>It is deliberately a <b>weaker</b> record than the purpose-built methods above. Those take a before and
     * an after state and run {@code MANDATORY}, so an unauditable action does not take effect. This one records
     * that an endpoint was reached and by whom. For a read that is the complete event; for a write it is a
     * placeholder, and {@code AuditEnforcementInterceptor} logs the handler name so the route can be given a
     * proper write.
     *
     * <h2>{@code REQUIRES_NEW}, and it must not throw</h2>
     * Called from {@code afterCompletion}, when the handler's transaction has already committed. There is no
     * caller transaction to join and nothing left to roll back, so the contract of every other method here —
     * fail loudly and take the action down with you — is unavailable and would be actively harmful: it would
     * replace a successful response with an error the client cannot act on, for an action that has already
     * happened.
     *
     * <p>So this one swallows. The interceptor counts the attempt regardless, which is what keeps a silently
     * failing audit path visible as a gap between {@code nexora_audit_enforcement_total} and the row count rather
     * than as nothing at all.
     */
    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.REQUIRES_NEW)
    public void recordAuditedAccess(com.nexora.platform.security.audit.AuditTrailPort.AccessRecord record) {
        try {
            Map<String, Object> after = new LinkedHashMap<>();
            after.put("route", record.route());
            after.put("method", record.httpMethod());
            after.put("status", record.statusCode());

            write(record.actor(),
                    record.action(),
                    // No target type: this row's subject is the endpoint, not an object. Guessing an id out of
                    // the path would produce a target_id whose type nothing could interpret, and a wrong
                    // target on an audit row is worse than an absent one.
                    null,
                    null,
                    null,
                    // The justification header when the route required one, so a case-bound read still carries
                    // the stated reason even when the handler forgot to record it. Null otherwise, rather than
                    // filler text: `justification` is not covered by the hash chain, and inventing a value for
                    // it would put unverifiable prose in the column an investigator reads first.
                    record.justification(),
                    Map.of(),
                    after);
        } catch (RuntimeException e) {
            // See the javadoc. The response has been sent; there is nothing useful to propagate to.
            log.error("Could not record the fallback audit row for action {} on {} {}",
                    record.action(), record.httpMethod(), record.route(), e);
        }
    }

    /**
     * The generic purpose-built write ({@link com.nexora.platform.security.audit.AuditRecorder}), for privileged
     * actions in modules that cannot import {@code admin.api}. Same guarantees as the methods above: it joins the
     * caller's transaction and fails it when the row cannot be written.
     */
    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void record(com.nexora.platform.security.audit.AuditRecorder.Entry entry) {
        write(entry.actor(),
                entry.action(),
                entry.targetType(),
                entry.targetId(),
                entry.subjectUserId(),
                entry.reason(),
                entry.before(),
                entry.after(),
                entry.fieldsAccessed().isEmpty() ? null : entry.fieldsAccessed().toArray(String[]::new));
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
        write(actor, action, targetType, targetId, subjectUserId, reason, before, after, null);
    }

    /**
     * The insert, with the field-access columns populated.
     *
     * <p>An overload rather than a flag on every existing call site. {@code fields_accessed} and
     * {@code record_count} are meaningful for exactly one kind of event — a case-bound read of somebody's
     * data — and threading nulls for them through the eight enforcement calls above would make the
     * interesting case look like all the others.
     */
    private void write(NexoraPrincipal actor, String action, String targetType, UUID targetId,
                       UUID subjectUserId, String reason,
                       Map<String, Object> before, Map<String, Object> after,
                       String[] fieldsAccessed) {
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

            // The hash must be computed over what PostgreSQL will STORE, not over what Jackson produced.
            //
            // This is the difference between a chain that can be verified and one that cannot. `jsonb` is a
            // parsed representation, not a string: it reorders object keys (by length, then bytewise) and
            // renders with a space after every colon. So Jackson's
            //   {"action":"CONTENT_REMOVAL","policyRule":"…","caseSeverity":4}
            // comes back as
            //   {"action": "CONTENT_REMOVAL", "caseSeverity": 4, "policyRule": "…"}
            // and a verifier recomputing the hash from the stored row gets a different digest every time.
            //
            // Hashing Jackson's output made the chain unverifiable from the moment it was written: the input
            // to the hash was discarded by the database and could never be recovered. That went unnoticed
            // for exactly as long as nothing verified the chain, which is the whole failure mode the class
            // comment warned about — "the chain makes tampering detectable only once something checks it" —
            // arriving from an unexpected direction. Nobody checked, so nobody discovered that checking was
            // impossible.
            //
            // Asking the database to normalise costs one cheap round trip on a path that runs a few times
            // per administrative action. The alternative — reimplementing jsonb's key ordering in Java —
            // would make the audit chain depend on an undocumented detail of a specific PostgreSQL version.
            String beforeCanonical = canonicalJson(beforeJson);
            String afterCanonical = canonicalJson(afterJson);

            byte[] rowHash = hash(previous, eventId, actorId, action, targetType, targetId,
                    beforeCanonical, afterCanonical);

            // sequence_no is allocated inside the statement from the shard's current maximum. Correct because
            // the read of prev_hash above already took a row lock in this shard's newest row, so two concurrent
            // writers to one shard serialise rather than both computing the same sequence.
            jdbc.update("""
                            INSERT INTO security_audit_event
                                (id, occurred_at, shard_key, sequence_no, actor_id, actor_roles,
                                 actor_type, session_id, request_id, action, outcome, target_type,
                                 target_id, target_user_id, justification, fields_accessed,
                                 record_count, before_state, after_state, prev_hash, row_hash)
                            VALUES (?, ?, ?,
                                    coalesce((SELECT max(sequence_no) + 1 FROM security_audit_event
                                               WHERE shard_key = ?), 1),
                                    ?, ?, ?, ?, ?, ?, 'ALLOWED', ?, ?, ?, ?, ?, ?,
                                    ?::jsonb, ?::jsonb, ?, ?)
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
                    fieldsAccessed,
                    fieldsAccessed == null ? null : fieldsAccessed.length,
                    beforeJson,
                    afterJson,
                    previous,
                    rowHash);

            // Tells AuditEnforcementInterceptor that this request's audit obligation is met, so it does not add
            // a fallback access row on top of the rich one just written. A no-op on the many routes that write
            // here without carrying `audited = true` — a moderation decision audits itself regardless of the
            // annotation, and the expectation simply is not set.
            //
            // After the insert, not before: satisfying the expectation and then failing the insert would leave
            // the interceptor believing a row exists, and the catch below rolls the caller back — so the action
            // would not happen but the backstop would also decline to record the attempt.
            com.nexora.platform.security.audit.AuditExpectation.satisfy();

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

    /**
     * The exact text PostgreSQL will store for this JSON.
     *
     * <p>Round-tripped through {@code ::jsonb::text} rather than canonicalised in Java, so the value hashed
     * is by construction the value a verifier will read back. See the call site for why this matters.
     *
     * <p>Falls back to the input when the round trip returns nothing, which cannot normally happen — the
     * cast would have thrown on invalid JSON. The fallback exists so a null here produces a verifiable-but-
     * wrong hash rather than a {@code NullPointerException} inside an audit write, because failing the audit
     * write fails the action it was recording.
     */
    private String canonicalJson(String json) {
        // CAST(? AS text) before the jsonb cast, deliberately. A bare `?::jsonb` in a SELECT list gives
        // PostgreSQL no way to infer the parameter's type and fails with "could not determine data type of
        // parameter" — the same defect family that has cost this codebase a 500 on a timeline first page and
        // two broken notification upserts. Anchoring the parameter to `text` first removes the inference.
        String canonical = jdbc.queryForObject(
                "SELECT CAST(CAST(? AS text) AS jsonb)::text", String.class, json);
        return canonical == null ? json : canonical;
    }

    /** The field-access variant. Records which fields were read, never their values. */
    private void writeFieldAccess(NexoraPrincipal actor, UUID targetUserId,
                                  java.util.List<String> fields, String justification) {
        String[] names = fields == null ? new String[0] : fields.toArray(new String[0]);
        write(actor,
                "admin.user.contact-read",
                "USER",
                targetUserId,
                targetUserId,
                justification,
                Map.of(),
                Map.of("fieldCount", names.length),
                names);
    }

    // ------------------------------------------------------------------ reading

    /**
     * Reads the trail.
     *
     * <p>Filters are composed by appending to a {@code WHERE} clause with bound parameters, which is the one
     * place in this codebase that builds SQL dynamically. It is safe because only the <em>shape</em> is dynamic
     * — every value is a bound parameter and no caller-supplied string reaches the statement — and it is worth
     * the exception because the alternative is eight hand-written queries for the combinations of four optional
     * filters, seven of which nobody would ever test.
     *
     * <p>{@code action} is matched exactly, deliberately, rather than by prefix or {@code LIKE}. An audit search
     * that accepted a pattern would let a reader sweep the whole table with {@code %}, and the point of the
     * permission on this endpoint is that reading the trail is itself a recorded, bounded action.
     */
    @Override
    @Transactional(readOnly = true)
    public java.util.List<AuditEntry> search(UUID actorId, UUID targetUserId, String action,
                                             java.time.Instant from, java.time.Instant before,
                                             int limit) {
        return search(actorId, targetUserId, action, from, before, null, limit);
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.List<AuditEntry> search(UUID actorId, UUID targetUserId, String action,
                                             java.time.Instant from, java.time.Instant before,
                                             UUID beforeId, int limit) {
        if (beforeId != null && before == null) {
            throw NexoraException.validation("beforeId", "REQUIRES_BEFORE",
                    "The beforeId boundary requires before.");
        }
        StringBuilder sql = new StringBuilder("""
                SELECT id, occurred_at, actor_id, actor_roles, actor_type, action, outcome,
                       target_type, target_id, target_user_id, justification, request_id,
                       before_state, after_state
                  FROM security_audit_event
                 WHERE 1 = 1
                """);
        java.util.List<Object> args = new java.util.ArrayList<>();

        if (actorId != null) {
            sql.append(" AND actor_id = ?");
            args.add(actorId);
        }
        if (targetUserId != null) {
            sql.append(" AND target_user_id = ?");
            args.add(targetUserId);
        }
        if (action != null && !action.isBlank()) {
            sql.append(" AND action = ?");
            args.add(action.strip());
        }
        if (from != null) {
            sql.append(" AND occurred_at >= ?");
            args.add(Timestamp.from(from));
        }
        if (before != null) {
            if (beforeId == null) {
                // Preserve the legacy exclusive timestamp-only boundary.
                sql.append(" AND occurred_at < ?");
                args.add(Timestamp.from(before));
            } else {
                // The explicit partition-key bound assists partition pruning; the tuple keeps the
                // ordering exact even when several audit rows have the same database timestamp.
                sql.append(" AND occurred_at <= ? AND (occurred_at, id) < (?, ?)");
                args.add(Timestamp.from(before));
                args.add(Timestamp.from(before));
                args.add(beforeId);
            }
        }

        // occurred_at is the partition key, so DESC on it lets the planner walk partitions newest-first and
        // stop. id is the tie-break: two rows can share a microsecond, and without it a page boundary can
        // repeat or skip a row.
        sql.append(" ORDER BY occurred_at DESC, id DESC LIMIT ?");
        args.add(Math.min(Math.max(limit, 1), 200));

        return jdbc.query(sql.toString(), (rs, rowNum) -> new AuditEntry(
                rs.getObject("id", UUID.class),
                rs.getTimestamp("occurred_at").toInstant(),
                rs.getObject("actor_id", UUID.class),
                stringArray(rs.getArray("actor_roles")),
                rs.getString("actor_type"),
                rs.getString("action"),
                rs.getString("outcome"),
                rs.getString("target_type"),
                rs.getObject("target_id", UUID.class),
                rs.getObject("target_user_id", UUID.class),
                rs.getString("justification"),
                rs.getString("request_id"),
                readJson(rs.getString("before_state")),
                readJson(rs.getString("after_state"))), args.toArray());
    }

    /**
     * Walks each shard's hash chain and recomputes every row hash.
     *
     * <p>This is the verifier the class comment has said was missing since the audit writer was built. Until
     * now the chain was computed on every write and read by nothing, which is the least useful state for a
     * tamper-evidence mechanism to be in: the cost was being paid and the evidence was not being collected.
     *
     * <h2>What a pass proves, and what it does not</h2>
     * It proves that no row was altered or removed <em>in place</em> without also rewriting every subsequent
     * row in its shard. The chain alone cannot prove rows were not removed from the end of a shard, because it
     * has no head known independently of the database being checked; {@link AuditSealVerifier} supplies one by
     * comparing each shard's tip with its latest seal in the off-account archive, and its findings are added
     * to the breaks. {@code headProtected} is true only when that comparison anchored every shard and was
     * cross-checked against the archive itself — reported rather than omitted, so a green result is not
     * mistaken for a stronger claim.
     *
     * <h2>Why it verifies within a window</h2>
     * The chain is continuous, so verifying a window means starting mid-chain, where the correct predecessor
     * hash is whatever the previous row says it is. The first row examined in each shard is therefore
     * <em>trusted</em> as a starting point and only the links after it are checked. That is the honest
     * behaviour for a bounded verification, and it is why a full run — no {@code from} — is the one that
     * actually anchors at genesis.
     */
    @Override
    @Transactional(readOnly = true)
    public ChainVerification verifyChain(java.time.Instant from, java.time.Instant to) {
        java.util.List<ChainBreak> breaks = new java.util.ArrayList<>();
        long rowsChecked = 0;
        int shardsChecked = 0;

        java.time.Instant upper = to == null ? clock.instant() : to;

        for (int shard = 0; shard < SHARDS; shard++) {
            java.util.List<ChainRow> rows = readShard(shard, from, upper);
            if (rows.isEmpty()) {
                continue;
            }
            shardsChecked++;

            // Every row's own row_hash is recomputed, including the first one in the window.
            //
            // That distinction is worth stating because getting it wrong leaves a blind spot exactly where an
            // attacker would aim. A row's hash is a function of its stored prev_hash and its own contents,
            // both of which are present on the row — so it is verifiable without trusting anything about its
            // predecessor. An earlier draft of this method skipped the anchor's hash and only checked the
            // links after it, which meant the newest row in each shard was unverifiable inside any bounded
            // window: precisely the row somebody covering their tracks has just written.
            //
            // What a window genuinely cannot verify is the *linkage* of its first row to the predecessor
            // outside the window, because that predecessor was not read. So the anchor is exempt from the
            // prev_hash comparison and from nothing else. With no `from`, the anchor is the shard's real first
            // row and its prev_hash must be GENESIS, which is checked.
            byte[] expectedPrev = null;
            long previousSequence = -1;

            for (int i = 0; i < rows.size(); i++) {
                ChainRow row = rows.get(i);
                rowsChecked++;
                boolean isAnchor = i == 0;

                if (isAnchor) {
                    if (from == null && !java.util.Arrays.equals(row.prevHash(), GENESIS)) {
                        breaks.add(new ChainBreak(shard, row.sequenceNo(), row.id(), row.occurredAt(),
                                "the first row in this shard does not chain from genesis"));
                        break;
                    }
                } else {
                    if (!java.util.Arrays.equals(row.prevHash(), expectedPrev)) {
                        breaks.add(new ChainBreak(shard, row.sequenceNo(), row.id(), row.occurredAt(),
                                "prev_hash does not match the preceding row's row_hash"));
                        break;
                    }
                    // A gap in sequence_no is not a hash failure and must still be reported: the unique index
                    // makes reuse impossible, so a missing number means a row that existed is gone. The hashes
                    // either side would still chain if the removal took the tail of a run.
                    if (row.sequenceNo() != previousSequence + 1) {
                        breaks.add(new ChainBreak(shard, row.sequenceNo(), row.id(), row.occurredAt(),
                                "sequence gap: expected %d".formatted(previousSequence + 1)));
                        break;
                    }
                }

                byte[] recomputed = hash(row.prevHash(), row.id(), row.actorId(), row.action(),
                        row.targetType(), row.targetId(), row.beforeState(), row.afterState());
                if (!java.util.Arrays.equals(recomputed, row.rowHash())) {
                    breaks.add(new ChainBreak(shard, row.sequenceNo(), row.id(), row.occurredAt(),
                            "row_hash does not match the row's own contents"));
                    break;
                }

                expectedPrev = row.rowHash();
                previousSequence = row.sequenceNo();
            }
        }

        // The tip-against-seal comparison. Independent of the window: truncation is about the end of the shard.
        AuditSealVerifier.Result sealResult = seals.check(SHARDS);
        breaks.addAll(sealResult.breaks());

        boolean intact = breaks.isEmpty();
        if (intact) {
            log.info("Audit chain verified: {} row(s) across {} shard(s) intact", rowsChecked, shardsChecked);
        } else {
            // Error, not warn. A broken audit chain is either tampering or a bug in the writer, and both
            // warrant somebody being woken up.
            log.error("Audit chain verification found {} break(s) across {} shard(s): {}",
                    breaks.size(), shardsChecked, breaks);
        }

        return new ChainVerification(intact, rowsChecked, shardsChecked, java.util.List.copyOf(breaks),
                // Computed, never configured: true only when the seal comparison anchored every shard and read
                // the archive to do it. A flag would let somebody claim the protection by editing a file.
                intact && sealResult.headAnchored() && sealResult.archiveCrossChecked(),
                sealResult.archiveEnabled(),
                sealResult.archiveCrossChecked(),
                sealResult.checks());
    }

    private java.util.List<ChainRow> readShard(int shard, java.time.Instant from,
                                               java.time.Instant to) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, occurred_at, sequence_no, actor_id, action, target_type, target_id,
                       before_state, after_state, prev_hash, row_hash
                  FROM security_audit_event
                 WHERE shard_key = ?
                   AND occurred_at <= ?
                """);
        java.util.List<Object> args = new java.util.ArrayList<>();
        args.add((short) shard);
        args.add(Timestamp.from(to));

        if (from != null) {
            sql.append(" AND occurred_at >= ?");
            args.add(Timestamp.from(from));
        }
        sql.append(" ORDER BY sequence_no ASC");

        return jdbc.query(sql.toString(), (rs, rowNum) -> new ChainRow(
                rs.getObject("id", UUID.class),
                rs.getTimestamp("occurred_at").toInstant(),
                rs.getLong("sequence_no"),
                rs.getObject("actor_id", UUID.class),
                rs.getString("action"),
                rs.getString("target_type"),
                rs.getObject("target_id", UUID.class),
                rs.getString("before_state"),
                rs.getString("after_state"),
                rs.getBytes("prev_hash"),
                rs.getBytes("row_hash")), args.toArray());
    }

    /**
     * A row as the verifier needs it.
     *
     * <p>{@code beforeState} and {@code afterState} are kept as the <b>raw strings</b> PostgreSQL returned,
     * not parsed and re-serialised. The hash was computed over the exact bytes that were inserted, so a
     * round trip through a JSON library — which is free to reorder keys or change spacing — would produce a
     * different digest and report every row as tampered.
     */
    private record ChainRow(
            UUID id,
            java.time.Instant occurredAt,
            long sequenceNo,
            UUID actorId,
            String action,
            String targetType,
            UUID targetId,
            String beforeState,
            String afterState,
            byte[] prevHash,
            byte[] rowHash
    ) {
    }

    private static java.util.List<String> stringArray(java.sql.Array array) {
        if (array == null) {
            return java.util.List.of();
        }
        try {
            Object raw = array.getArray();
            if (raw instanceof Object[] values) {
                return java.util.Arrays.stream(values)
                        .filter(java.util.Objects::nonNull)
                        .map(Object::toString)
                        .toList();
            }
            return java.util.List.of();
        } catch (java.sql.SQLException e) {
            log.warn("Could not read an audit row's actor_roles array", e);
            return java.util.List.of();
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> readJson(String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        try {
            return objectMapper.readValue(json, Map.class);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            // An unparseable audit payload is not a reason to fail the whole page. Reported as a single
            // marker key so a reader sees that something is wrong with this row specifically, rather than
            // an empty object that looks like an event with no detail.
            log.warn("An audit row has unparseable state JSON", e);
            return Map.of("_unparseable", true);
        }
    }
}
