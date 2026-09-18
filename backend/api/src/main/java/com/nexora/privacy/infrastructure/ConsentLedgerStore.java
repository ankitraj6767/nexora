package com.nexora.privacy.infrastructure;

import com.nexora.privacy.api.ConsentDecision;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.platform.id.Uuid7;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Reads and appends {@code privacy_consent_record}.
 *
 * <h2>Nothing read this table before now</h2>
 * It has existed since {@code V1003} and the only Java that referenced it was the export participant
 * (which lists its columns) and the erasure participant (which counts its rows and deliberately keeps
 * them). Meanwhile {@code PRIVACY_MODEL.md} §8.1 said the server "re-checks consent from
 * {@code privacy_consent_record}" on every analytics event. Nothing re-checked anything, because nothing
 * could read it.
 *
 * <h2>Plain JDBC, and append-only by construction</h2>
 * Following {@code AuditWriter} for the same reasons: the table is append-only, so an entity's update and
 * delete capability would be dead weight, and nothing should be able to load a consent record into a
 * mutable object. There is no {@code update} and no {@code delete} method here — a withdrawal is
 * {@link #append} with {@link ConsentDecision.Outcome#WITHDRAWN}.
 *
 * <h2>Latest-per-subject is a window function, not a loop</h2>
 * The batch read uses {@code DISTINCT ON}, which is what the {@code (user_id, purpose, decided_at DESC)}
 * index exists for. The obvious alternative — fetch every row for these users and pick the newest in Java
 * — reads an unbounded history to answer a question about one row, and the history grows every time
 * somebody changes their mind.
 */
@Repository
public class ConsentLedgerStore {

    private final JdbcTemplate jdbc;

    public ConsentLedgerStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** The most recent decision for an account and purpose. */
    @Transactional(readOnly = true)
    public Optional<ConsentDecision> latestFor(UUID userId, ConsentPurpose purpose) {
        if (userId == null) {
            return Optional.empty();
        }
        List<ConsentDecision> rows = jdbc.query("""
                        SELECT decision, consent_version, region, decided_at, expires_at
                          FROM privacy_consent_record
                         WHERE user_id = ? AND purpose = ?
                         ORDER BY decided_at DESC
                         LIMIT 1
                        """,
                ConsentLedgerStore::mapDecision,
                userId, purpose.storedValue());
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.get(0));
    }

    /**
     * The most recent decision for each of several accounts.
     *
     * <p>Absent from the map means no decision has ever been recorded for that account, which is a
     * different fact from a recorded denial and must stay distinguishable — in an opt-in region both
     * refuse, but only one of them means the user was asked.
     */
    @Transactional(readOnly = true)
    public Map<UUID, ConsentDecision> latestFor(Collection<UUID> userIds, ConsentPurpose purpose) {
        if (userIds == null || userIds.isEmpty()) {
            return Map.of();
        }
        Set<UUID> ids = new LinkedHashSet<>(userIds);
        ids.remove(null);
        if (ids.isEmpty()) {
            return Map.of();
        }

        String placeholders = String.join(",", java.util.Collections.nCopies(ids.size(), "?"));
        Object[] args = new Object[ids.size() + 1];
        int index = 0;
        for (UUID id : ids) {
            args[index++] = id;
        }
        args[index] = purpose.storedValue();

        Map<UUID, ConsentDecision> latest = new HashMap<>(ids.size());
        jdbc.query("""
                        SELECT DISTINCT ON (user_id)
                               user_id, decision, consent_version, region, decided_at, expires_at
                          FROM privacy_consent_record
                         WHERE user_id IN (%s) AND purpose = ?
                         ORDER BY user_id, decided_at DESC
                        """.formatted(placeholders),
                resultSet -> {
                    latest.put(resultSet.getObject("user_id", UUID.class),
                            mapDecision(resultSet, 0));
                },
                args);
        return Map.copyOf(latest);
    }

    /**
     * The most recent decision for a device, for pre-signup consent.
     *
     * <p>In consent-required regions a decision is captured before an account exists, keyed to a hashed
     * device id. Unused by the current clients — nothing writes a device-scoped record yet — and
     * implemented because the ingestion path has an anonymous branch that would otherwise have no way to
     * ever be permitted, which would quietly make pre-signup telemetry unreachable by design rather than
     * by decision.
     */
    @Transactional(readOnly = true)
    public Optional<ConsentDecision> latestForDevice(byte[] deviceIdHash, ConsentPurpose purpose) {
        if (deviceIdHash == null || deviceIdHash.length == 0) {
            return Optional.empty();
        }
        List<ConsentDecision> rows = jdbc.query("""
                        SELECT decision, consent_version, region, decided_at, expires_at
                          FROM privacy_consent_record
                         WHERE device_id_hash = ? AND purpose = ?
                         ORDER BY decided_at DESC
                         LIMIT 1
                        """,
                ConsentLedgerStore::mapDecision,
                deviceIdHash, purpose.storedValue());
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.get(0));
    }

    /**
     * Appends a decision. Never updates one.
     *
     * @param mechanism one of {@code BANNER}, {@code SETTINGS}, {@code SIGNUP_FLOW}, {@code GPC_SIGNAL},
     *                  {@code REGIONAL_DEFAULT}; enforced by a check constraint
     * @param requestId the correlation id of the request that produced the decision, or null when there is no
     *                  request — a regional default applied by a worker has no {@code X-Request-Id} and must
     *                  record that honestly rather than borrowing an unrelated one.
     *                  <p>Passed in rather than read from {@code RequestContext} here. This class is
     *                  infrastructure, and a store that reaches for ambient request state is a store that
     *                  cannot be exercised without a servlet container
     *                  ({@code LayerArchTest.infrastructureDoesNotDependOnWeb}). It also silently recorded
     *                  {@code null} whenever it was called from anywhere other than a request thread, which is
     *                  a gap in a consent ledger that nothing would have surfaced
     */
    /**
     * The mechanism on the newest record for a subject and purpose.
     *
     * <h2>Why this is separate from {@link #latestFor(UUID, ConsentPurpose)}</h2>
     * {@link com.nexora.privacy.api.ConsentDecision} deliberately does not carry the mechanism. Its consumer is
     * {@code ConsentRule}, whose job is to decide whether processing is permitted, and that decision must be
     * indifferent to how the person expressed it — a grant through the settings screen and a grant through the
     * signup flow permit exactly the same thing, and a rule that could tell them apart is a rule that will
     * eventually treat them differently.
     *
     * <p>One caller needs the mechanism and it is not a rule: {@code GlobalPrivacyControlSignal} runs on every
     * authenticated request and has to know whether the newest record is already its own, because appending one
     * per request would write thousands of identical rows a day into an append-only table. So this returns the
     * mechanism alone rather than widening the record every rule consumes.
     *
     * @return the mechanism string as stored, or empty when there is no record for this subject and purpose
     */
    @Transactional(readOnly = true)
    public Optional<String> latestMechanismFor(UUID userId, ConsentPurpose purpose) {
        List<String> rows = jdbc.queryForList("""
                        SELECT mechanism
                          FROM privacy_consent_record
                         WHERE user_id = ? AND purpose = ?
                         ORDER BY decided_at DESC
                         LIMIT 1
                        """,
                String.class, userId, purpose.storedValue());
        return rows.isEmpty() ? Optional.empty() : Optional.ofNullable(rows.get(0));
    }

    @Transactional
    public void append(UUID userId,
                       byte[] deviceIdHash,
                       ConsentPurpose purpose,
                       ConsentDecision.Outcome outcome,
                       int consentVersion,
                       String mechanism,
                       String region,
                       String requestId,
                       Instant decidedAt,
                       Instant expiresAt) {
        if (userId == null && (deviceIdHash == null || deviceIdHash.length == 0)) {
            // Mirrors privacy_consent_record_subject. Refused here so the caller gets a readable
            // message rather than a constraint violation from three frames down.
            throw new IllegalArgumentException(
                    "A consent record needs either a userId or a deviceIdHash");
        }
        jdbc.update("""
                        INSERT INTO privacy_consent_record
                            (id, user_id, device_id_hash, purpose, decision, consent_version,
                             mechanism, region, request_id, decided_at, expires_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                Uuid7.generate(),
                userId,
                deviceIdHash,
                purpose.storedValue(),
                outcome.name(),
                consentVersion,
                mechanism,
                region,
                requestId,
                Timestamp.from(decidedAt),
                expiresAt == null ? null : Timestamp.from(expiresAt));
    }

    private static ConsentDecision mapDecision(java.sql.ResultSet rs, int rowNum)
            throws java.sql.SQLException {
        Timestamp expires = rs.getTimestamp("expires_at");
        return new ConsentDecision(
                // An unrecognised decision string is treated as a refusal rather than as an error. The
                // column has a check constraint, so this can only happen if the constraint and the enum
                // have diverged — and the safe reading of "a consent value we do not understand" is that
                // it does not grant anything.
                ConsentDecision.Outcome.fromStored(rs.getString("decision"))
                        .orElse(ConsentDecision.Outcome.DENIED),
                rs.getInt("consent_version"),
                rs.getString("region"),
                rs.getTimestamp("decided_at").toInstant(),
                expires == null ? null : expires.toInstant());
    }
}
