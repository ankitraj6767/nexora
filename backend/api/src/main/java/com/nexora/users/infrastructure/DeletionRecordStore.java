package com.nexora.users.infrastructure;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.account.AccountErasure;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The two {@code jsonb} writes the deletion saga makes.
 *
 * <p>JDBC with an explicit {@code ?::jsonb} cast rather than a mapped field. Hibernate sends a {@code String}
 * field bound to a {@code jsonb} column as {@code varchar}, PostgreSQL refuses the statement, and the failure is
 * not local — it breaks every insert on the table, which is how it took a whole feature down the first two times
 * it happened here. {@code DataRequestEntity} therefore leaves {@code retention_exceptions} unmapped and this class
 * owns it.
 */
@Repository
public class DeletionRecordStore {

    private static final Logger log = LoggerFactory.getLogger(DeletionRecordStore.class);

    /**
     * How long after a deletion the last backup containing the data expires.
     *
     * <p>Thirty-five days: the thirty-day backup retention plus five days of margin for a snapshot that was taken
     * just before the retention boundary and has not yet aged out. Stated to the person, so it errs late — telling
     * somebody their data is out of backups a few days before it is would be the one kind of inaccuracy here that
     * actually matters.
     */
    private static final int BACKUP_HORIZON_DAYS = 35;

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    public DeletionRecordStore(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /** The date the last backup containing this deletion's data expires. */
    public static LocalDate backupHorizonFor(Instant requestedAt) {
        return requestedAt.atZone(java.time.ZoneOffset.UTC).toLocalDate()
                .plusDays(BACKUP_HORIZON_DAYS);
    }

    /**
     * Records what survived, on the deletion request.
     *
     * <p>Written even when nothing survived — as an empty array rather than left null. The distinction is the point:
     * a null column means "we never worked this out", and an empty array means "we worked it out and the answer was
     * nothing". Only the second is something to tell somebody.
     */
    @Transactional
    public void recordRetentions(UUID requestId, List<AccountErasure.Retention> retained) {
        jdbc.update(
                "UPDATE privacy_data_request SET retention_exceptions = ?::jsonb WHERE id = ?",
                serialise(retained), requestId);
    }

    /**
     * Registers the deletion for replay after a restore.
     *
     * <p>This row is the reason a disaster recovery does not resurrect somebody we erased. Any restore whose
     * point-in-time precedes {@code completedAt} contains their data, so the deletion must be replayed against the
     * restored database <em>before</em> it serves traffic ({@code DISASTER_RECOVERY.md} §3.1 step 4). Skipping it is
     * classified a SEV2, which is the correct severity: the failure is not an outage, it is telling somebody their
     * data was deleted and then serving it again.
     *
     * <p>The manifest holds the participant list and row counts rather than any of the data. That is enough to
     * replay — the replay re-runs the participants — and it means the register itself is not a description of the
     * person it is about.
     *
     * <p>Idempotent on {@code deletion_request_id}, which carries a unique constraint. A retried saga updates rather
     * than failing.
     */
    @Transactional
    public void registerForReplay(UUID userId,
                                  UUID requestId,
                                  Instant requestedAt,
                                  Instant completedAt,
                                  Map<String, Integer> rowsByParticipant,
                                  List<AccountErasure.Retention> retained) {
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("participants", rowsByParticipant);
        manifest.put("retained", retentionEntries(retained));
        manifest.put("schemaVersion", 1);

        String manifestJson;
        try {
            manifestJson = json.writeValueAsString(manifest);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            // Fatal. A replay register with no manifest is a row that says "replay something" without saying what.
            throw new IllegalStateException("Could not serialise the deletion manifest", e);
        }

        jdbc.update(
                """
                INSERT INTO privacy_deletion_replay (
                    id, user_id, deletion_request_id, requested_at, completed_at,
                    backup_horizon, manifest)
                VALUES (?, ?, ?, ?, ?, ?, ?::jsonb)
                ON CONFLICT (deletion_request_id) DO UPDATE SET
                    completed_at = EXCLUDED.completed_at,
                    manifest = EXCLUDED.manifest
                """,
                Uuid7.generate(),
                userId,
                requestId,
                java.sql.Timestamp.from(requestedAt),
                java.sql.Timestamp.from(completedAt),
                java.sql.Date.valueOf(backupHorizonFor(requestedAt)),
                manifestJson);

        log.info("Registered deletion {} for replay (horizon {})",
                requestId, backupHorizonFor(requestedAt));
    }

    private String serialise(List<AccountErasure.Retention> retained) {
        try {
            return json.writeValueAsString(retentionEntries(retained));
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("Could not serialise the retention list", e);
        }
    }

    private static List<Map<String, Object>> retentionEntries(List<AccountErasure.Retention> retained) {
        if (retained == null) {
            return List.of();
        }
        List<Map<String, Object>> entries = new ArrayList<>(retained.size());
        for (AccountErasure.Retention retention : retained) {
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("what", retention.what());
            entry.put("why", retention.why());
            entry.put("until", retention.until() == null ? null : retention.until().toString());
            entries.add(entry);
        }
        return entries;
    }
}
