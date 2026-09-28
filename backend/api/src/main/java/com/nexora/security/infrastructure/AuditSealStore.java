package com.nexora.security.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.UUID;

/**
 * The seal ledger ({@code security_audit_seal}, V1052) and the reads of {@code security_audit_event} that sealing
 * and seal verification need.
 *
 * <p>Insert and select only: the table is {@code INSERT_ONLY} in {@code nexora_append_only_policy} and carries a
 * trigger that refuses {@code UPDATE} and {@code DELETE}, so there is deliberately no method that could need either.
 */
@Repository
public class AuditSealStore {

    /** Namespace for the per-shard advisory lock ({@code 'NXAS'}), so it cannot collide with another lock user. */
    private static final int LOCK_CLASS = 0x4E584153;

    private final JdbcTemplate jdbc;

    public AuditSealStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Takes the shard's sealing lock for the rest of the current transaction, if nobody holds it.
     *
     * <p>Two {@code workers} instances run the sealer. Without this they would both compute seal N for a shard,
     * one would win the write-once create and the other would see a conflict that looks exactly like a rolled-back
     * ledger. {@code MANDATORY}: a transaction-scoped lock outside a transaction is released immediately.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean tryLockShard(int shard) {
        Boolean locked = jdbc.queryForObject("SELECT pg_try_advisory_xact_lock(?, ?)", Boolean.class,
                LOCK_CLASS, shard);
        return Boolean.TRUE.equals(locked);
    }

    @Transactional(readOnly = true)
    public Optional<SealRecord> latest(int shard) {
        List<SealRecord> rows = jdbc.query(SELECT_SEAL + " WHERE shard_key = ? ORDER BY seal_index DESC LIMIT 1",
                SEAL_MAPPER, (short) shard);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.get(0));
    }

    /** Every seal of a shard, oldest first. Small: one row per sealed batch. */
    @Transactional(readOnly = true)
    public List<SealRecord> all(int shard) {
        return jdbc.query(SELECT_SEAL + " WHERE shard_key = ? ORDER BY seal_index ASC", SEAL_MAPPER, (short) shard);
    }

    @Transactional
    public void insert(SealRecord seal) {
        jdbc.update("""
                        INSERT INTO security_audit_seal
                            (shard_key, seal_index, from_seq, to_seq, first_event_id, last_event_id, row_count,
                             last_row_hash, prev_seal_hash, seal_hash, batch_sha256, archive_bucket,
                             manifest_key, batch_key, sealed_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                (short) seal.shard(), seal.sealIndex(), seal.fromSeq(), seal.toSeq(),
                seal.firstEventId(), seal.lastEventId(), seal.rowCount(),
                seal.lastRowHash(), seal.prevSealHash(), seal.sealHash(), seal.batchSha256(),
                seal.archiveLocation(), seal.manifestKey(), seal.batchKey(), Timestamp.from(seal.sealedAt()));
    }

    /**
     * The next rows of a shard after a sequence number, in order, with every column the archive keeps.
     *
     * <p>{@code before_state} and {@code after_state} are read as the raw {@code jsonb} text, the exact string the
     * row hash was computed over, so a batch object can be re-verified from its own contents.
     */
    @Transactional(readOnly = true)
    public List<SealableRow> rowsAfter(int shard, long afterSeq, int limit) {
        return jdbc.query("""
                        SELECT id, occurred_at, shard_key, sequence_no, actor_id, actor_roles, actor_type,
                               session_id, request_id, action, outcome, target_type, target_id, target_user_id,
                               justification, fields_accessed, record_count,
                               before_state::text AS before_state, after_state::text AS after_state,
                               prev_hash, row_hash, schema_version
                          FROM security_audit_event
                         WHERE shard_key = ? AND sequence_no > ?
                         ORDER BY sequence_no ASC
                         LIMIT ?
                        """,
                (rs, rowNum) -> toSealable(rs), (short) shard, afterSeq, limit);
    }

    /** The newest sequence number in a shard, if it has any rows. */
    @Transactional(readOnly = true)
    public OptionalLong maxSequence(int shard) {
        Long max = jdbc.queryForObject("SELECT max(sequence_no) FROM security_audit_event WHERE shard_key = ?",
                Long.class, (short) shard);
        return max == null ? OptionalLong.empty() : OptionalLong.of(max);
    }

    /** The stored row hash at one position of a shard, if that row exists. */
    @Transactional(readOnly = true)
    public Optional<byte[]> rowHashAt(int shard, long sequenceNo) {
        List<byte[]> rows = jdbc.query(
                "SELECT row_hash FROM security_audit_event WHERE shard_key = ? AND sequence_no = ?",
                (rs, rowNum) -> rs.getBytes(1), (short) shard, sequenceNo);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.get(0));
    }

    private static SealableRow toSealable(ResultSet rs) throws SQLException {
        Map<String, Object> document = new LinkedHashMap<>();
        UUID id = rs.getObject("id", UUID.class);
        long sequence = rs.getLong("sequence_no");
        document.put("id", id.toString());
        document.put("occurredAt", rs.getTimestamp("occurred_at").toInstant().toString());
        document.put("shardKey", rs.getShort("shard_key"));
        document.put("sequenceNo", sequence);
        document.put("actorId", string(rs.getObject("actor_id", UUID.class)));
        document.put("actorRoles", strings(rs.getArray("actor_roles")));
        document.put("actorType", rs.getString("actor_type"));
        document.put("sessionId", string(rs.getObject("session_id", UUID.class)));
        document.put("requestId", rs.getString("request_id"));
        document.put("action", rs.getString("action"));
        document.put("outcome", rs.getString("outcome"));
        document.put("targetType", rs.getString("target_type"));
        document.put("targetId", string(rs.getObject("target_id", UUID.class)));
        document.put("targetUserId", string(rs.getObject("target_user_id", UUID.class)));
        document.put("justification", rs.getString("justification"));
        document.put("fieldsAccessed", strings(rs.getArray("fields_accessed")));
        int recordCount = rs.getInt("record_count");
        document.put("recordCount", rs.wasNull() ? null : recordCount);
        document.put("beforeState", rs.getString("before_state"));
        document.put("afterState", rs.getString("after_state"));
        byte[] prevHash = rs.getBytes("prev_hash");
        byte[] rowHash = rs.getBytes("row_hash");
        document.put("prevHash", java.util.HexFormat.of().formatHex(prevHash));
        document.put("rowHash", java.util.HexFormat.of().formatHex(rowHash));
        document.put("schemaVersion", rs.getInt("schema_version"));
        return new SealableRow(sequence, id, prevHash, rowHash, document);
    }

    private static String string(UUID value) {
        return value == null ? null : value.toString();
    }

    private static List<String> strings(Array array) throws SQLException {
        if (array == null) {
            return null;
        }
        Object raw = array.getArray();
        if (raw instanceof Object[] values) {
            List<String> out = new ArrayList<>(values.length);
            Arrays.stream(values).forEach(v -> out.add(v == null ? null : v.toString()));
            return out;
        }
        return List.of();
    }

    private static final String SELECT_SEAL = """
            SELECT shard_key, seal_index, from_seq, to_seq, first_event_id, last_event_id, row_count,
                   last_row_hash, prev_seal_hash, seal_hash, batch_sha256, archive_bucket, manifest_key,
                   batch_key, sealed_at
              FROM security_audit_seal
            """;

    private static final RowMapper<SealRecord> SEAL_MAPPER = (rs, rowNum) -> new SealRecord(
            rs.getShort("shard_key"),
            rs.getLong("seal_index"),
            rs.getLong("from_seq"),
            rs.getLong("to_seq"),
            rs.getObject("first_event_id", UUID.class),
            rs.getObject("last_event_id", UUID.class),
            rs.getInt("row_count"),
            rs.getBytes("last_row_hash"),
            rs.getBytes("prev_seal_hash"),
            rs.getBytes("seal_hash"),
            rs.getBytes("batch_sha256"),
            rs.getString("archive_bucket"),
            rs.getString("manifest_key"),
            rs.getString("batch_key"),
            rs.getTimestamp("sealed_at").toInstant());

    /** One ledger row. */
    public record SealRecord(
            int shard,
            long sealIndex,
            long fromSeq,
            long toSeq,
            UUID firstEventId,
            UUID lastEventId,
            int rowCount,
            byte[] lastRowHash,
            byte[] prevSealHash,
            byte[] sealHash,
            byte[] batchSha256,
            String archiveLocation,
            String manifestKey,
            String batchKey,
            Instant sealedAt
    ) {
    }

    /**
     * An audit row ready to be archived.
     *
     * @param document every column, in a fixed order, as the batch object stores it
     */
    public record SealableRow(long sequenceNo, UUID id, byte[] prevHash, byte[] rowHash,
                              Map<String, Object> document) {
    }
}
