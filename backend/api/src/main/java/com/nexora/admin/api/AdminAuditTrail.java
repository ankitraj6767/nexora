package com.nexora.admin.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Writing and reading {@code security_audit_event} from {@code admin}.
 *
 * <h2>Two directions, one port, on purpose</h2>
 * Splitting the write and the read would suggest they are independently useful. They are not: the reason
 * {@code admin} writes an audit row is so that the read below can answer "who did this", and every
 * administrative action in this module is expected to appear in that answer. Keeping them adjacent makes
 * a new write method that nothing can read — or a read surface with nothing written to it — visibly odd.
 *
 * <p>Implemented by {@code security}, which owns the table. The write side is deliberately
 * {@code MANDATORY} on the implementation: an administrative action whose audit row cannot be written
 * must not commit, which is only enforceable if the audit write shares the caller's transaction.
 *
 * <h2>The read is itself a privileged action</h2>
 * The audit log is a record of staff behaviour and of which accounts staff looked at, so reading it is
 * gated on {@code audit:log:read} / {@code audit:log:search} and is not held by {@code MODERATOR}. That
 * is a separation-of-duties choice: the people whose actions it records should not be the people who
 * can search it.
 */
public interface AdminAuditTrail {

    /**
     * Records an account-state change.
     *
     * <p>{@code identity.transitionState} deliberately does not persist its {@code reason} — it logs it
     * and says so. This is where the durable record comes from, which is why the caller passes both
     * states rather than letting this re-read the row: by the time the audit write runs, the row already
     * says the new value, so a re-read could only ever record "changed to X from X".
     */
    void recordAccountStateChange(NexoraPrincipal actor,
                                  UUID targetUserId,
                                  NexoraPrincipal.AccountState before,
                                  NexoraPrincipal.AccountState after,
                                  String reason);

    /** Records a role grant or revocation. */
    void recordRoleChange(NexoraPrincipal actor, UUID targetUserId, String role, boolean granted,
                          String reason);

    /**
     * Records the ending of somebody else's session or sessions.
     *
     * @param sessionId the specific session, or null when every session was ended
     * @param count how many sessions ended, so a mass revocation is distinguishable from a single one
     *              without correlating rows
     */
    void recordSessionRevocation(NexoraPrincipal actor, UUID targetUserId, UUID sessionId, int count,
                                 String reason);

    /**
     * Records a case-bound read of contact details.
     *
     * <p>An audit row for a <em>read</em>, which most reads do not get. Contact details are the field an
     * administrator is most likely to look up for a reason that is not the stated one, so the access
     * itself is the thing worth recording — {@code fields_accessed} exists in the schema for exactly
     * this.
     */
    void recordContactRead(NexoraPrincipal actor, UUID targetUserId, List<String> fields,
                           String justification);

    /**
     * Searches the trail, newest first.
     *
     * <p>Every filter is optional and they compose with AND. The legacy {@code before} boundary is
     * exclusive to that timestamp. For an exact continuation through timestamp ties, pair it with
     * {@code beforeId} using the overload below.
     *
     * @param actorId    who performed the action
     * @param targetUserId which account the action was about
     * @param action     exact action name, e.g. {@code admin.role.granted}
     */
    List<AuditEntry> search(UUID actorId, UUID targetUserId, String action, Instant from,
                            Instant before, int limit);

    /** Exact newest-first tuple continuation; {@code beforeId} is only valid with {@code before}. */
    List<AuditEntry> search(UUID actorId, UUID targetUserId, String action, Instant from,
                            Instant before, UUID beforeId, int limit);

    /**
     * Verifies the hash chain.
     *
     * <p>The chain has been computed since the audit writer was built and nothing has ever checked it,
     * which means it has been providing evidence nobody read. This walks each shard in sequence order,
     * recomputes every row hash from its predecessor, and reports the first break per shard.
     *
     * <p>What a pass does and does not mean: it proves no row was altered or removed <em>in place</em>
     * without also rewriting every later row in that shard. Where the off-account archive is enabled it also
     * compares each shard's tip with its latest seal ({@code security_audit_seal}): a tip behind the last
     * sealed row is truncation, a row at the sealed position with a different hash is a rewrite, and both are
     * reported as breaks. {@code headProtected} is true only when every shard with rows is sealed, every seal
     * check passed, and the seal ledger itself was cross-checked against the archive.
     */
    ChainVerification verifyChain(Instant from, Instant to);

    // ------------------------------------------------------------------ types

    /**
     * One audit row as a reader sees it.
     *
     * <p>{@code beforeState} and {@code afterState} are returned as already-parsed maps rather than raw
     * JSON strings, so a client cannot accidentally render an unparsed blob and call it an audit trail.
     */
    record AuditEntry(
            UUID id,
            Instant occurredAt,
            UUID actorId,
            List<String> actorRoles,
            String actorType,
            String action,
            String outcome,
            String targetType,
            UUID targetId,
            UUID targetUserId,
            String justification,
            String requestId,
            Map<String, Object> beforeState,
            Map<String, Object> afterState
    ) {
    }

    /**
     * @param intact       true when every examined shard chained correctly
     * @param rowsChecked  how many rows were walked. A verification that checked nothing is not a pass,
     *                     and this is what lets a caller tell the two apart
     * @param breaks       the first break found in each shard, empty when intact
     * @param headProtected whether the chain head is anchored outside this database and was checked against
     *                     that anchor. Surfaced rather than omitted so a green result is not read as a stronger
     *                     claim than it is
     * @param archiveEnabled      whether sealing to the off-account archive is configured here
     * @param archiveCrossChecked whether the seal ledger was compared with the archive objects themselves (needs
     *                     read access to the archive); false means the seal checks trust the ledger table
     * @param seals        one entry per shard that has rows or seals, empty when the archive is disabled
     */
    record ChainVerification(
            boolean intact,
            long rowsChecked,
            int shardsChecked,
            List<ChainBreak> breaks,
            boolean headProtected,
            boolean archiveEnabled,
            boolean archiveCrossChecked,
            List<SealCheck> seals
    ) {

        /** Without the archive: the shape before V1052. */
        public ChainVerification(boolean intact, long rowsChecked, int shardsChecked, List<ChainBreak> breaks,
                                 boolean headProtected) {
            this(intact, rowsChecked, shardsChecked, breaks, headProtected, false, false, List.of());
        }
    }

    /**
     * The chain tip of one shard against its latest seal.
     *
     * @param status        {@code OK}, {@code UNSEALED} (rows, no seal yet), {@code TRUNCATED}, {@code REWRITTEN},
     *                      {@code LEDGER_BROKEN} or {@code ARCHIVE_MISMATCH}
     * @param lastSealIndex the newest seal's index, 0 when none
     * @param lastSealedSeq the sequence number that seal anchors, 0 when none
     * @param dbTipSeq      the newest sequence number in the database, 0 when the shard is empty
     * @param unsealedRows  rows after the last seal: written since the last sealer pass, and not yet protected
     *                      against end-truncation
     * @param archiveChecked whether this shard's latest seal was compared with the archive
     */
    record SealCheck(int shardKey, String status, long sealsChecked, long lastSealIndex, long lastSealedSeq,
                     long dbTipSeq, long unsealedRows, boolean archiveChecked, String detail) {
    }

    record ChainBreak(int shardKey, long sequenceNo, UUID eventId, Instant occurredAt, String detail) {
    }
}
