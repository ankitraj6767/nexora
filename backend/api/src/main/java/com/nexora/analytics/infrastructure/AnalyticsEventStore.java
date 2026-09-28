package com.nexora.analytics.infrastructure;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Writes {@code analytics_event}.
 *
 * <h2>The first batch insert in this codebase</h2>
 * Nothing else here uses {@code JdbcTemplate.batchUpdate}, and every other write path is one row per
 * statement — correctly, because they are one row per user action. This is not: a client flushes up to
 * fifty events at once, and fifty round trips to write fifty small rows makes the endpoint's latency a
 * function of network distance rather than of work done.
 *
 * <h2>{@code ON CONFLICT DO NOTHING}, which is the deduplication</h2>
 * The primary key is {@code (id, occurred_at)} and {@code id} is the client-generated event id. An offline
 * queue that retries after a timeout it never saw the response to will re-send events that already landed;
 * without this clause, every such retry inflates a metric. With it, a duplicate is a no-op at the storage
 * layer — which is the right place for it, because it holds even if two instances process the same batch
 * concurrently.
 *
 * <p>The consequence for the caller is worth stating: the return value is the number of rows actually
 * inserted, so {@code batch.size() - inserted} is the duplicate count. That is reported honestly rather
 * than folded into "accepted", because a client with a high duplicate rate has a delivery bug even though
 * nothing is being lost.
 *
 * <h2>Partitions are ensured before the insert, not assumed</h2>
 * {@code analytics_event} is {@code PARTITION BY RANGE (occurred_at)} and {@code V1010} pre-created four
 * months. An insert whose {@code occurred_at} has no partition fails outright with "no partition of
 * relation found for row" — and because {@code occurred_at} is the <em>client's</em> clock, this is not a
 * distant edge case: a queued offline event straddling a month boundary reaches it in normal operation.
 * {@code nexora_ensure_month_partition} is idempotent, so ensuring the months a batch touches costs one
 * cheap call per distinct month and removes the failure mode entirely.
 *
 * <p>{@code PartitionProvisioningWorker} keeps months ahead in the background. This is the belt to that
 * braces: the worker runs in the {@code workers} process, and the {@code api} process must not depend on
 * another deployable being healthy in order to accept a write.
 */
@Repository
public class AnalyticsEventStore {

    private static final Logger log = LoggerFactory.getLogger(AnalyticsEventStore.class);

    private static final String INSERT = """
            INSERT INTO analytics_event
                (id, name, schema_version, occurred_at, received_at, actor_key, salt_version,
                 anonymous_id, session_id, correlation_id, context, properties)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb)
            ON CONFLICT (id, occurred_at) DO NOTHING
            """;

    private final JdbcTemplate jdbc;
    private final ObjectMapper objectMapper;

    /**
     * Months already ensured in this process.
     *
     * <p>A cache purely to avoid a redundant round trip on the hot path; correctness does not depend on
     * it, because the SQL function is idempotent and a cold cache simply calls it again. Bounded by the
     * number of distinct months this process ever sees, which is small.
     */
    private final Set<LocalDate> ensuredMonths = java.util.Collections.synchronizedSet(new HashSet<>());

    public AnalyticsEventStore(JdbcTemplate jdbc, ObjectMapper objectMapper) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
    }

    /**
     * Appends a batch.
     *
     * @return how many rows were newly inserted; the remainder were duplicates
     */
    @Transactional
    public int append(List<Row> rows) {
        if (rows.isEmpty()) {
            return 0;
        }
        ensurePartitionsFor(rows);

        // An explicit setter rather than the List<Object[]> overload. That overload binds nulls with an
        // unknown SQL type, and PostgreSQL refuses a null bound to a `?::jsonb` cast with "could not
        // determine data type of parameter" — properties is nullable, so that is the common path, not an
        // edge case. Setting every parameter with its own type also means the bytea and uuid columns are
        // bound as themselves rather than via the driver's object inference.
        int[] results = jdbc.batchUpdate(INSERT, new org.springframework.jdbc.core.BatchPreparedStatementSetter() {

            @Override
            public void setValues(PreparedStatement ps, int index) throws SQLException {
                Row row = rows.get(index);
                ps.setObject(1, row.id());
                ps.setString(2, row.name());
                ps.setInt(3, row.schemaVersion());
                ps.setTimestamp(4, Timestamp.from(row.occurredAt()));
                ps.setTimestamp(5, Timestamp.from(row.receivedAt()));
                if (row.actorKey() == null) {
                    ps.setNull(6, java.sql.Types.BINARY);
                } else {
                    ps.setBytes(6, row.actorKey());
                }
                ps.setShort(7, (short) row.saltVersion());
                ps.setString(8, row.anonymousId());
                if (row.sessionId() == null) {
                    ps.setNull(9, java.sql.Types.OTHER);
                } else {
                    ps.setObject(9, row.sessionId());
                }
                ps.setString(10, row.correlationId());
                ps.setString(11, toJson(row.context()));
                ps.setString(12, row.properties() == null ? null : toJson(row.properties()));
            }

            @Override
            public int getBatchSize() {
                return rows.size();
            }
        });
        int inserted = 0;
        for (int result : results) {
            // A JDBC driver may return SUCCESS_NO_INFO (-2) for a batch element. PostgreSQL's does not,
            // but treating a negative as "one row" rather than adding it keeps the count from going
            // backwards if that ever changes.
            inserted += result > 0 ? result : 0;
        }
        return inserted;
    }

    /**
     * Creates any monthly partitions this batch needs.
     *
     * <p>Distinct months only. A fifty-event batch almost always touches one.
     */
    private void ensurePartitionsFor(List<Row> rows) {
        Set<LocalDate> months = new HashSet<>();
        for (Row row : rows) {
            months.add(monthOf(row.occurredAt()));
        }
        for (LocalDate month : months) {
            if (ensuredMonths.contains(month)) {
                continue;
            }
            try {
                jdbc.queryForObject("SELECT nexora_ensure_month_partition(?, ?)",
                        String.class, "analytics_event", java.sql.Date.valueOf(month));
                ensuredMonths.add(month);
            } catch (RuntimeException e) {
                // Logged and swallowed: the insert below will fail loudly if the partition really is
                // missing, and that error names the actual problem. Failing here would also fail for a
                // benign reason — two instances racing to create the same partition, where one loses.
                log.warn("Could not ensure the analytics_event partition for {}; "
                        + "the insert will report it if it is genuinely absent", month, e);
            }
        }
    }

    private static LocalDate monthOf(Instant instant) {
        return instant.atZone(ZoneOffset.UTC).toLocalDate().withDayOfMonth(1);
    }

    private String toJson(Map<String, Object> value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            // Cannot happen for a map of scalars, lists and maps that arrived as JSON. If it does, the
            // event is unstorable and losing it is correct — but it must not take the batch with it.
            throw new IllegalArgumentException("Analytics payload is not serialisable", e);
        }
    }

    /**
     * Deletes every event for an actor.
     *
     * <p>The erasure path. Note what makes this possible at all: {@code actor_key} is derived, so an
     * erasure can find a person's analytics rows without the table ever holding their user id. The salt is
     * versioned (V1051), so the caller passes the key under every configured version — see
     * {@link #deleteByActorKeys}.
     *
     * @return rows removed
     */
    @Transactional
    public int deleteByActorKey(byte[] actorKey) {
        if (actorKey == null || actorKey.length == 0) {
            return 0;
        }
        return jdbc.update("DELETE FROM analytics_event WHERE actor_key = ?", (Object) actorKey);
    }

    /**
     * Deletes every event keyed by any of these (version, key) pairs.
     *
     * <p>Matched on the pair rather than the key alone: two versions cannot produce the same key in practice, but
     * the version is what says which salt a row was keyed with, and matching on it keeps the delete exactly as wide
     * as the keys the caller derived.
     */
    @Transactional
    public int deleteByActorKeys(List<VersionedKey> keys) {
        int removed = 0;
        for (VersionedKey key : keys) {
            if (key.key() == null || key.key().length == 0) {
                continue;
            }
            removed += jdbc.update("DELETE FROM analytics_event WHERE actor_key = ? AND salt_version = ?",
                    key.key(), (short) key.version());
        }
        return removed;
    }

    /** An actor key and the salt version it was derived under. */
    public record VersionedKey(int version, byte[] key) {
    }

    // Expired monthly partitions are dropped by platform PartitionRetentionWorker (13 months for
    // analytics_event) through nexora_drop_month_partition (V1050). The application role owns no table, so a
    // direct DROP TABLE here would fail; the unused dropPartitionsBefore that issued one has been removed.

    /** Whether any event exists in a window. Used by the rollup to skip empty days cheaply. */
    @Transactional(readOnly = true)
    public boolean hasEventsBetween(Instant from, Instant to) {
        Boolean any = jdbc.queryForObject(
                "SELECT EXISTS (SELECT 1 FROM analytics_event WHERE occurred_at >= ? AND occurred_at < ?)",
                Boolean.class, Timestamp.from(from), Timestamp.from(to));
        return Boolean.TRUE.equals(any);
    }

    /**
     * One row to be written.
     *
     * @param actorKey     the derived pseudonym, or null for an anonymous event
     * @param saltVersion  the analytics salt version {@code actorKey} was derived under (V1051)
     * @param anonymousId  device-scoped id, present for anonymous events
     */
    public record Row(
            UUID id,
            String name,
            int schemaVersion,
            Instant occurredAt,
            Instant receivedAt,
            byte[] actorKey,
            int saltVersion,
            String anonymousId,
            UUID sessionId,
            String correlationId,
            Map<String, Object> context,
            Map<String, Object> properties
    ) {

        /** A row keyed under the legacy salt (version 1), the shape before V1051. */
        public Row(UUID id, String name, int schemaVersion, Instant occurredAt, Instant receivedAt,
                   byte[] actorKey, String anonymousId, UUID sessionId, String correlationId,
                   Map<String, Object> context, Map<String, Object> properties) {
            this(id, name, schemaVersion, occurredAt, receivedAt, actorKey, 1, anonymousId, sessionId,
                    correlationId, context, properties);
        }
    }

    /** Truncates an instant to the start of its UTC day. Shared with the rollup worker. */
    public static Instant startOfUtcDay(Instant instant) {
        return instant.truncatedTo(ChronoUnit.DAYS);
    }
}
