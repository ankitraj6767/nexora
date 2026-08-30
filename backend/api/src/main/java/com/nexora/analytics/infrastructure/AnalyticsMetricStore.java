package com.nexora.analytics.infrastructure;

import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.api.ConsentBucket;
import com.nexora.analytics.api.MetricKey;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.stream.Collectors;

/**
 * Reads {@code analytics_event} and writes {@code analytics_daily_metric} and {@code analytics_cohort}.
 *
 * <h2>Upsert, because a rollup will be run twice</h2>
 * Every write is {@code INSERT ... ON CONFLICT (primary key) DO UPDATE}. There is no distributed scheduler
 * lock anywhere in this system — no ShedLock, no advisory lock — so two {@code workers} instances both fire
 * their nightly job, and a redeploy during the window runs it again. Making the write idempotent is
 * cheaper and more robust than introducing a lock, and it also means a manual recompute after fixing a
 * derivation is safe.
 *
 * <p>This is the same reasoning the rest of the codebase applies with {@code FOR UPDATE SKIP LOCKED} for
 * queue claiming, arriving at a different mechanism because the problem is different: a queue must not
 * process one row twice, whereas a rollup computing the same answer twice is harmless as long as it
 * overwrites rather than accumulates.
 *
 * <h2>Aggregated in SQL, not in Java</h2>
 * These queries scan a day of a high-volume partitioned table. Streaming the rows into the JVM to count
 * them would move gigabytes to compute a handful of integers, and the partition pruning that makes the
 * scan affordable only happens if the date predicate is in the query.
 */
@Repository
public class AnalyticsMetricStore {

    private static final String UPSERT_METRIC = """
            INSERT INTO analytics_daily_metric
                (metric_date, metric_key, dimension, value, sample_size, computed_at)
            VALUES (?, ?, ?, ?, ?, now())
            ON CONFLICT (metric_date, metric_key, dimension) DO UPDATE
               SET value = excluded.value,
                   sample_size = excluded.sample_size,
                   computed_at = excluded.computed_at
            """;

    private static final String UPSERT_COHORT = """
            INSERT INTO analytics_cohort (cohort_date, day_offset, cohort_size, retained)
            VALUES (?, ?, ?, ?)
            ON CONFLICT (cohort_date, day_offset) DO UPDATE
               SET cohort_size = excluded.cohort_size,
                   retained = excluded.retained
            """;

    /**
     * The strictly-necessary event names, as a SQL literal list.
     *
     * <p>Built from the enum at class-init rather than written out, so adding an event cannot leave the
     * audience metrics reading a stale list. Safe to interpolate: the values come from
     * {@link AnalyticsEventName#wireName()}, which is a lowercased Java identifier and cannot contain a
     * quote — the alternative, a bind parameter per name, would mean a hundred-odd placeholders whose
     * count changes with the enum.
     */
    private static final String NECESSARY_NAMES = Arrays.stream(AnalyticsEventName.values())
            .filter(name -> name.bucket() == ConsentBucket.NECESSARY)
            .map(name -> "'" + name.wireName() + "'")
            .collect(Collectors.joining(","));

    private final JdbcTemplate jdbc;

    public AnalyticsMetricStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    // ------------------------------------------------------------------ writes

    @Transactional
    public void writeMetric(LocalDate date, MetricKey metric, String dimension,
                            BigDecimal value, Integer sampleSize) {
        jdbc.update(UPSERT_METRIC,
                java.sql.Date.valueOf(date),
                metric.key(),
                dimension == null || dimension.isBlank() ? "all" : dimension,
                value,
                sampleSize);
    }

    @Transactional
    public void writeCohort(LocalDate cohortDate, int dayOffset, int cohortSize, int retained) {
        jdbc.update(UPSERT_COHORT,
                java.sql.Date.valueOf(cohortDate), (short) dayOffset, cohortSize, retained);
    }

    // ------------------------------------------------------------------ reads

    /**
     * Distinct actors with any strictly-necessary event in a window.
     *
     * <p>Necessary events only, per {@code EVENT_SCHEMA.md} §6. That choice is what makes the number
     * meaningful across regions: consent-gated events do not fire at all for an account in an opt-in
     * region that has not agreed, so a DAU built on them would report Europe as nearly empty and the
     * measurement would track consent rates rather than usage.
     *
     * <p>Anonymous events are excluded — {@code actor_key} is null for them, and {@code count(distinct
     * actor_key)} skips nulls. Correct here: a pre-login device is not a distinct active user, and
     * counting {@code anonymous_id} would double-count anybody who then signed in.
     */
    @Transactional(readOnly = true)
    public int distinctActors(Instant from, Instant to) {
        Integer count = jdbc.queryForObject("""
                        SELECT count(DISTINCT actor_key)
                          FROM analytics_event
                         WHERE occurred_at >= ? AND occurred_at < ?
                           AND name IN (%s)
                        """.formatted(NECESSARY_NAMES),
                Integer.class, Timestamp.from(from), Timestamp.from(to));
        return count == null ? 0 : count;
    }

    /** How many events with any of these names occurred in a window. */
    @Transactional(readOnly = true)
    public long countEvents(Instant from, Instant to, AnalyticsEventName... names) {
        if (names.length == 0) {
            return 0;
        }
        String placeholders = String.join(",", java.util.Collections.nCopies(names.length, "?"));
        List<Object> args = new ArrayList<>();
        args.add(Timestamp.from(from));
        args.add(Timestamp.from(to));
        for (AnalyticsEventName name : names) {
            args.add(name.wireName());
        }
        Long count = jdbc.queryForObject("""
                        SELECT count(*)
                          FROM analytics_event
                         WHERE occurred_at >= ? AND occurred_at < ?
                           AND name IN (%s)
                        """.formatted(placeholders),
                Long.class, args.toArray());
        return count == null ? 0 : count;
    }

    /**
     * Event counts grouped by a string property, for the dimensioned metrics.
     *
     * @param property the JSON key inside {@code properties} to group by, e.g. {@code category}
     */
    @Transactional(readOnly = true)
    public List<DimensionCount> countByProperty(Instant from, Instant to,
                                                AnalyticsEventName name, String property) {
        return jdbc.query("""
                        SELECT coalesce(properties ->> ?, 'unknown') AS dimension,
                               count(*)                              AS total,
                               count(DISTINCT actor_key)             AS actors
                          FROM analytics_event
                         WHERE occurred_at >= ? AND occurred_at < ?
                           AND name = ?
                         GROUP BY 1
                        """,
                (rs, rowNum) -> new DimensionCount(
                        rs.getString("dimension"), rs.getLong("total"), rs.getInt("actors")),
                property, Timestamp.from(from), Timestamp.from(to), name.wireName());
    }

    /**
     * The actors who registered on a day.
     *
     * <p>The cohort. {@code registration_completed} is a strictly-necessary event, which is what makes a
     * retention curve computable for every account rather than only for those who consented to analytics —
     * if the cohort were built from a gated event, retention in opt-in regions would be unmeasurable.
     */
    @Transactional(readOnly = true)
    public int cohortSize(LocalDate day) {
        Instant from = day.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant to = day.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();
        Integer count = jdbc.queryForObject("""
                        SELECT count(DISTINCT actor_key)
                          FROM analytics_event
                         WHERE occurred_at >= ? AND occurred_at < ?
                           AND name = ?
                        """,
                Integer.class, Timestamp.from(from), Timestamp.from(to),
                AnalyticsEventName.REGISTRATION_COMPLETED.wireName());
        return count == null ? 0 : count;
    }

    /**
     * How many of a day's cohort were active {@code dayOffset} days later.
     *
     * <p>One query with a self-join on {@code actor_key} rather than fetching the cohort into Java and
     * asking about each member. The obvious implementation — select the cohort, then one query per actor —
     * is an N+1 whose N is a day's signups.
     */
    @Transactional(readOnly = true)
    public int cohortRetained(LocalDate cohortDate, int dayOffset) {
        Instant cohortFrom = cohortDate.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant cohortTo = cohortDate.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();
        LocalDate returnDay = cohortDate.plusDays(dayOffset);
        Instant returnFrom = returnDay.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant returnTo = returnDay.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();

        Integer count = jdbc.queryForObject("""
                        SELECT count(DISTINCT c.actor_key)
                          FROM analytics_event c
                          JOIN analytics_event r ON r.actor_key = c.actor_key
                         WHERE c.occurred_at >= ? AND c.occurred_at < ?
                           AND c.name = ?
                           AND r.occurred_at >= ? AND r.occurred_at < ?
                           AND r.name IN (%s)
                        """.formatted(NECESSARY_NAMES),
                Integer.class,
                Timestamp.from(cohortFrom), Timestamp.from(cohortTo),
                AnalyticsEventName.REGISTRATION_COMPLETED.wireName(),
                Timestamp.from(returnFrom), Timestamp.from(returnTo));
        return count == null ? 0 : count;
    }

    /**
     * A stored metric, if it has been computed and clears the minimum bucket size.
     *
     * <p>{@link Optional#empty()} covers "not computed"; a present value below
     * {@link MetricKey#MINIMUM_BUCKET_SIZE} is returned so the caller can refuse it explicitly with
     * {@code AGGREGATE_MINIMUM_NOT_MET} rather than have it silently vanish.
     */
    @Transactional(readOnly = true)
    public Optional<StoredMetric> readMetric(LocalDate date, MetricKey metric, String dimension) {
        List<StoredMetric> rows = jdbc.query("""
                        SELECT value, sample_size
                          FROM analytics_daily_metric
                         WHERE metric_date = ? AND metric_key = ? AND dimension = ?
                        """,
                (rs, rowNum) -> {
                    int sampleSize = rs.getInt("sample_size");
                    return new StoredMetric(
                            rs.getBigDecimal("value"),
                            rs.wasNull() ? null : sampleSize);
                },
                java.sql.Date.valueOf(date), metric.key(),
                dimension == null || dimension.isBlank() ? "all" : dimension);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.get(0));
    }

    /** A metric series over a date range, for the admin read surface. */
    @Transactional(readOnly = true)
    public List<MetricPoint> readSeries(MetricKey metric, LocalDate from, LocalDate to) {
        return jdbc.query("""
                        SELECT metric_date, dimension, value, sample_size
                          FROM analytics_daily_metric
                         WHERE metric_key = ? AND metric_date >= ? AND metric_date <= ?
                         ORDER BY metric_date, dimension
                        """,
                (rs, rowNum) -> {
                    int sampleSize = rs.getInt("sample_size");
                    return new MetricPoint(
                            rs.getDate("metric_date").toLocalDate(),
                            rs.getString("dimension"),
                            rs.getBigDecimal("value"),
                            rs.wasNull() ? null : sampleSize);
                },
                metric.key(), java.sql.Date.valueOf(from), java.sql.Date.valueOf(to));
    }

    /** Stored cohort rows in a date range. */
    @Transactional(readOnly = true)
    public List<CohortRow> readCohorts(LocalDate from, LocalDate to) {
        return jdbc.query("""
                        SELECT cohort_date, day_offset, cohort_size, retained
                          FROM analytics_cohort
                         WHERE cohort_date >= ? AND cohort_date <= ?
                         ORDER BY cohort_date, day_offset
                        """,
                (rs, rowNum) -> new CohortRow(
                        rs.getDate("cohort_date").toLocalDate(),
                        rs.getShort("day_offset"),
                        rs.getInt("cohort_size"),
                        rs.getInt("retained")),
                java.sql.Date.valueOf(from), java.sql.Date.valueOf(to));
    }

    public record DimensionCount(String dimension, long total, int actors) {
    }

    public record CohortRow(LocalDate cohortDate, int dayOffset, int cohortSize, int retained) {

        /**
         * Retained as a fraction of the cohort.
         *
         * <p>Computed here rather than stored, so it cannot disagree with its own numerator and
         * denominator — which is exactly what happens when a rate is persisted alongside the counts it
         * came from and one of the three is later recomputed.
         */
        public BigDecimal retentionRate() {
            if (cohortSize == 0) {
                return BigDecimal.ZERO.setScale(4, java.math.RoundingMode.HALF_UP);
            }
            return BigDecimal.valueOf(retained)
                    .divide(BigDecimal.valueOf(cohortSize), 4, java.math.RoundingMode.HALF_UP);
        }
    }

    public record StoredMetric(BigDecimal value, Integer sampleSize) {

        public boolean clearsMinimumBucket() {
            // A null sample size means the metric is not actor-scoped (a raw event count, for instance),
            // so there is no bucket to be too small. Treated as clearing rather than as failing, because
            // refusing a total event count for "too few actors" would be nonsense.
            return sampleSize == null || sampleSize >= MetricKey.MINIMUM_BUCKET_SIZE;
        }
    }

    public record MetricPoint(LocalDate date, String dimension, BigDecimal value, Integer sampleSize) {
    }
}
