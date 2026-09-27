package com.nexora.identity.infrastructure;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.platform.account.AccountErasure;
import com.nexora.platform.account.AccountTombstone;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * {@code identity}'s implementation of {@link AccountTombstone}.
 *
 * <h2>Written with JDBC rather than an entity, deliberately</h2>
 * {@code identity_user_tombstone} has a {@code jsonb} column and a {@code bytea[]} column, and this class inserts
 * once per deleted account and never reads back. Mapping it as an entity would buy nothing and cost the specific
 * failure this codebase has hit twice: Hibernate sends a {@code String} field to a {@code jsonb} column as
 * {@code varchar}, PostgreSQL refuses it, and every insert on the table breaks. The {@code ?::jsonb} cast below is
 * the fix, and it only exists on the JDBC path.
 *
 * <h2>The account row is deleted, not marked</h2>
 * {@code DELETED} exists as an account state and is not used here. A row that says {@code state = 'DELETED'} still
 * holds the handle, the display name, the birth date and the region — it is the account, wearing a label. Deleting
 * it frees the handle, cascades the contact and role rows, and leaves nothing to be accidentally read by a query
 * that forgot to filter on state. That last point is worth more than it sounds: every join in the system would
 * otherwise need to know about a state it will never otherwise see.
 */
@Service
public class AccountTombstoneWriter implements AccountTombstone {

    private static final Logger log = LoggerFactory.getLogger(AccountTombstoneWriter.class);

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final PrincipalLoader principalLoader;
    private final String pseudonymisationKey;

    public AccountTombstoneWriter(JdbcTemplate jdbc,
                                  ObjectMapper json,
                                  PrincipalLoader principalLoader,
                                  NexoraProperties properties) {
        this.jdbc = jdbc;
        this.json = json;
        this.principalLoader = principalLoader;
        this.pseudonymisationKey = properties.secrets().pseudonymisationKey().reveal();
    }

    @Override
    @Transactional
    public void seal(SealCommand command) {
        // The handle is read before the row goes, because the tombstone keeps a hash of it. Note this is the last
        // moment either value exists.
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT handle, registration_cluster_id, state FROM identity_user WHERE id = ?",
                command.userId());

        if (rows.isEmpty()) {
            boolean alreadySealed = Boolean.TRUE.equals(jdbc.queryForObject(
                    "SELECT EXISTS (SELECT 1 FROM identity_user_tombstone WHERE user_id = ?)",
                    Boolean.class, command.userId()));
            if (alreadySealed) {
                // A retry after the seal committed. Nothing to do, and not an error: the saga is allowed to run
                // again and this is what "already finished" looks like from here.
                log.info("Account {} is already sealed", command.userId());
                return;
            }
            throw NexoraException.notFound(ErrorCode.USER_NOT_FOUND);
        }

        Map<String, Object> row = rows.get(0);
        String handle = (String) row.get("handle");
        Object clusterId = row.get("registration_cluster_id");
        String state = (String) row.get("state");

        byte[] pseudonym = Hashing.hmacSha256(pseudonymisationKey, command.userId().toString());
        byte[] handleHash = handle == null ? null : Hashing.sha256(handle);

        // Contact hashes, read while identity_email still has rows. Empty when the erasure participant has already
        // run — which is the normal case, since it runs in the same band before the seal. Kept anyway because the
        // column exists for the case where a seal happens without a full erasure (a legal-hold release, say), and
        // an empty array is the honest value rather than a missing one.
        List<byte[]> contactHashes = jdbc.queryForList(
                "SELECT lookup_hash FROM identity_email WHERE user_id = ?"
                        + " UNION ALL SELECT lookup_hash FROM identity_phone WHERE user_id = ?",
                byte[].class, command.userId(), command.userId());

        String retentionJson = writeRetentions(command.retained());

        jdbc.update(
                """
                INSERT INTO identity_user_tombstone (
                    user_id, pseudonym_id, deletion_request_id, deleted_at,
                    handle_hash, contact_hashes, registration_cluster_id,
                    ban_signal_flags, retention_exceptions, backup_horizon)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?)
                ON CONFLICT (user_id) DO UPDATE SET
                    deleted_at = EXCLUDED.deleted_at,
                    retention_exceptions = EXCLUDED.retention_exceptions,
                    backup_horizon = EXCLUDED.backup_horizon
                """,
                command.userId(),
                pseudonym,
                command.deletionRequestId(),
                java.sql.Timestamp.from(command.completedAt()),
                handleHash,
                contactHashes.toArray(new byte[0][]),
                clusterId,
                banSignalFlags(state),
                retentionJson,
                java.sql.Date.valueOf(command.backupHorizon()));

        int deleted = jdbc.update("DELETE FROM identity_user WHERE id = ?", command.userId());

        // The account's abilities have just changed to "none". Any cached principal must go, or a session that
        // somehow survived would keep the old state for up to the cache TTL.
        principalLoader.invalidate(command.userId());

        log.info("Sealed account {} (request={}, rows deleted={}, retentions={}, backup horizon={})",
                command.userId(), command.deletionRequestId(), deleted,
                command.retained().size(), command.backupHorizon());
    }

    /**
     * Flags that must outlive the account.
     *
     * <p>Only what the state itself tells us. A banned account that deletes itself is the ban-evasion case the
     * column exists for, and losing that on deletion would make "delete and re-register" the cheapest way to clear
     * a ban.
     *
     * <p>Deliberately not populated from the moderation record. Those rows survive the deletion on their own and
     * are still keyed by the same user id, so copying a summary here would create a second, staler answer to the
     * same question.
     */
    private static String[] banSignalFlags(String state) {
        List<String> flags = new ArrayList<>();
        if ("BANNED".equals(state)) {
            flags.add("DELETED_WHILE_BANNED");
        }
        if ("SUSPENDED".equals(state)) {
            flags.add("DELETED_WHILE_SUSPENDED");
        }
        return flags.toArray(new String[0]);
    }

    private String writeRetentions(List<AccountErasure.Retention> retained) {
        if (retained == null || retained.isEmpty()) {
            // Null rather than an empty array: the column means "what survived", and "nothing" is better said by
            // the absence of a document than by an empty one that reads as an unfinished write.
            return null;
        }
        try {
            List<Map<String, Object>> entries = new ArrayList<>(retained.size());
            for (AccountErasure.Retention retention : retained) {
                Map<String, Object> entry = new java.util.LinkedHashMap<>();
                entry.put("what", retention.what());
                entry.put("why", retention.why());
                entry.put("until", retention.until() == null ? null : retention.until().toString());
                entries.add(entry);
            }
            return json.writeValueAsString(entries);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            // Fatal on purpose. A tombstone that silently loses the retention list is a record claiming a clean
            // deletion, which is the one thing this must never be.
            throw new IllegalStateException("Could not serialise the retention list", e);
        }
    }
}
