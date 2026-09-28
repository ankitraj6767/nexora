package com.nexora.analytics.infrastructure;

import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.api.ConsentBucket;
import com.nexora.analytics.api.CohortRow;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.api.MetricPoint;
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

    /**
     * The analytics salt version new events are keyed under. Rows keyed under any other version are mapped
     * forward through {@code analytics_actor_key_link} before being counted — see {@link #canonicalEvents()}.
     */
    private final int activeSaltVersion;

    @org.springframework.beans.factory.annotation.Autowired
    public AnalyticsMetricStore(JdbcTemplate jdbc,
                                com.nexora.analytics.domain.AnalyticsSaltProperties salts) {
        this.jdbc = jdbc;
        this.activeSaltVersion = salts.analyticsSaltActiveVersion();
    }

    /** The single-salt deployment. */
    public AnalyticsMetricStore(JdbcTemplate jdbc) {
        this(jdbc, com.nexora.analytics.domain.AnalyticsSaltProperties.legacyOnly());
    }

    /**
     * {@code analytics_event e}, joined to the salt-rotation linkage so that {@link #ACTOR} is one value per
     * person across a transition window.
     *
     * <h2>Why every distinct-actor query goes through this</h2>
     * During a salt rotation a returning account has rows under two keys: the old salt's, written before the
     * rotation, and the active salt's. Counted as-is, that is two actors — DAU, WAU, MAU, every cohort and every
     * funnel inflated by exactly the people who came back. {@code ActorKeyLinker} writes {@code old → new} the
     * first time the account is seen under the active version, so mapping an old-version row through the link
     * gives it the key its newer rows carry. A row with no link (an account not seen since the rotation) keeps its
     * own key, which is correct: nothing else represents that person.
     *
     * <p>The join is restricted to links that end at the <em>active</em> version, so one row maps to at most one
     * key even if linkage from an earlier rotation is still present. Outside a window the join matches nothing
     * ({@code salt_version} equals the active version on every new row) and costs one index probe per old row.
     *
     * <p>The active version is an {@code int} from configuration, so formatting it into the statement cannot
     * carry anything but digits.
     */
    String canonicalEvents() {
        return """
                analytics_event e
                LEFT JOIN analytics_actor_key_link lk
                       ON e.salt_version <> %1$d
                      AND lk.old_version = e.salt_version
                      AND lk.old_key = e.actor_key
                      AND lk.new_version = %1$d
                """.formatted(activeSaltVersion);
    }

    /** The canonical actor key expression over {@link #canonicalEvents()}. */
    static final String ACTOR = "coalesce(lk.new_key, e.actor_key)";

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
                        SELECT count(DISTINCT %s)
                          FROM %s
                         WHERE e.occurred_at >= ? AND e.occurred_at < ?
                           AND e.name IN (%s)
                        """.formatted(ACTOR, canonicalEvents(), NECESSARY_NAMES),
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
                        SELECT coalesce(e.properties ->> ?, 'unknown') AS dimension,
                               count(*)                                AS total,
                               count(DISTINCT %s)                      AS actors
                          FROM %s
                         WHERE e.occurred_at >= ? AND e.occurred_at < ?
                           AND e.name = ?
                         GROUP BY 1
                        """.formatted(ACTOR, canonicalEvents()),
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
                        SELECT count(DISTINCT %s)
                          FROM %s
                         WHERE e.occurred_at >= ? AND e.occurred_at < ?
                           AND e.name = ?
                        """.formatted(ACTOR, canonicalEvents()),
                Integer.class, Timestamp.from(from), Timestamp.from(to),
                AnalyticsEventName.REGISTRATION_COMPLETED.wireName());
        return count == null ? 0 : count;
    }

    /**
     * How many of a day's cohort were active {@code dayOffset} days later.
     *
     * <p>One query joining the two days' canonical actor sets rather than fetching the cohort into Java and
     * asking about each member. The obvious implementation — select the cohort, then one query per actor —
     * is an N+1 whose N is a day's signups. Joined on the canonical key, so a D30 return after a salt rotation
     * is still the same person as the registration before it.
     */
    @Transactional(readOnly = true)
    public int cohortRetained(LocalDate cohortDate, int dayOffset) {
        Instant cohortFrom = cohortDate.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant cohortTo = cohortDate.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();
        LocalDate returnDay = cohortDate.plusDays(dayOffset);
        Instant returnFrom = returnDay.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant returnTo = returnDay.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();

        Integer count = jdbc.queryForObject("""
                        WITH cohort AS (
                            SELECT DISTINCT %1$s AS k
                              FROM %2$s
                             WHERE e.occurred_at >= ? AND e.occurred_at < ?
                               AND e.name = ?
                               AND e.actor_key IS NOT NULL
                        ), returned AS (
                            SELECT DISTINCT %1$s AS k
                              FROM %2$s
                             WHERE e.occurred_at >= ? AND e.occurred_at < ?
                               AND e.name IN (%3$s)
                               AND e.actor_key IS NOT NULL
                        )
                        SELECT count(*) FROM cohort JOIN returned USING (k)
                        """.formatted(ACTOR, canonicalEvents(), NECESSARY_NAMES),
                Integer.class,
                Timestamp.from(cohortFrom), Timestamp.from(cohortTo),
                AnalyticsEventName.REGISTRATION_COMPLETED.wireName(),
                Timestamp.from(returnFrom), Timestamp.from(returnTo));
        return count == null ? 0 : count;
    }

    /**
     * The activation funnel for one registration cohort ({@code EVENT_SCHEMA.md} §6, {@code PRD.md} §8.1).
     *
     * <p>Per account registered on {@code cohortDate}: within seven days of <em>its own</em>
     * {@code registration_completed}, did it send {@code onboarding_completed}; did it make at least three
     * connections ({@code follow_created} or {@code friend_request_accepted}, counted per distinct
     * {@code targetUserId} so a follow–unfollow–follow loop is one connection); and did it send at least one
     * {@code post_created} or {@code comment_created}. The steps are cumulative — each count is a subset of the
     * one before — and not order-sensitive inside the window: somebody who posts before finishing onboarding and
     * then finishes it has activated, because ordering would measure a UI path rather than whether the account
     * became a participant.
     *
     * <p>Everything is joined on the canonical actor key, so a salt rotation inside the seven days does not break
     * the chain between a registration and the activity that follows it.
     *
     * <p>Only {@code registration_completed} is strictly necessary; the later steps are consent-gated, so an
     * account without analytics consent can never count as activated. The rate is therefore a lower bound in
     * opt-in regions, and the dashboard caveat says so.
     */
    @Transactional(readOnly = true)
    public ActivationFunnel activationFunnel(LocalDate cohortDate) {
        Instant from = cohortDate.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant to = cohortDate.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();
        // The latest registration on the day is at `to`, so the last event that can count is before to + 7 days.
        Instant windowEnd = to.plus(java.time.Duration.ofDays(ACTIVATION_WINDOW_DAYS));

        return jdbc.queryForObject("""
                        WITH reg AS (
                            SELECT %1$s AS k, min(e.occurred_at) AS registered_at
                              FROM %2$s
                             WHERE e.occurred_at >= ? AND e.occurred_at < ?
                               AND e.name = ?
                               AND e.actor_key IS NOT NULL
                             GROUP BY 1
                        ), later AS (
                            SELECT %1$s AS k, e.name, e.occurred_at,
                                   coalesce(e.properties ->> 'targetUserId', e.id::text) AS target
                              FROM %2$s
                             WHERE e.occurred_at >= ? AND e.occurred_at < ?
                               AND e.name IN (?, ?, ?, ?, ?)
                               AND e.actor_key IS NOT NULL
                        ), per_account AS (
                            SELECT r.k,
                                   coalesce(bool_or(l.name = ?), false) AS onboarded,
                                   count(DISTINCT l.target) FILTER (WHERE l.name IN (?, ?)) AS connections,
                                   coalesce(bool_or(l.name IN (?, ?)), false) AS contributed
                              FROM reg r
                              LEFT JOIN later l
                                     ON l.k = r.k
                                    AND l.occurred_at >= r.registered_at
                                    AND l.occurred_at < r.registered_at + make_interval(days => ?)
                             GROUP BY r.k
                        )
                        SELECT count(*)                                                           AS registered,
                               count(*) FILTER (WHERE onboarded)                                  AS onboarded,
                               count(*) FILTER (WHERE onboarded AND connections >= ?)             AS connected,
                               count(*) FILTER (WHERE onboarded AND connections >= ? AND contributed) AS activated
                          FROM per_account
                        """.formatted(ACTOR, canonicalEvents()),
                (rs, rowNum) -> new ActivationFunnel(
                        rs.getInt("registered"), rs.getInt("onboarded"),
                        rs.getInt("connected"), rs.getInt("activated")),
                Timestamp.from(from), Timestamp.from(to),
                AnalyticsEventName.REGISTRATION_COMPLETED.wireName(),
                Timestamp.from(from), Timestamp.from(windowEnd),
                AnalyticsEventName.ONBOARDING_COMPLETED.wireName(),
                AnalyticsEventName.FOLLOW_CREATED.wireName(),
                AnalyticsEventName.FRIEND_REQUEST_ACCEPTED.wireName(),
                AnalyticsEventName.POST_CREATED.wireName(),
                AnalyticsEventName.COMMENT_CREATED.wireName(),
                AnalyticsEventName.ONBOARDING_COMPLETED.wireName(),
                AnalyticsEventName.FOLLOW_CREATED.wireName(),
                AnalyticsEventName.FRIEND_REQUEST_ACCEPTED.wireName(),
                AnalyticsEventName.POST_CREATED.wireName(),
                AnalyticsEventName.COMMENT_CREATED.wireName(),
                ACTIVATION_WINDOW_DAYS,
                ACTIVATION_MIN_CONNECTIONS,
                ACTIVATION_MIN_CONNECTIONS);
    }

    /** {@code PRD.md} §8.1: "within 7 days". */
    public static final int ACTIVATION_WINDOW_DAYS = 7;

    /** {@code PRD.md} §8.1: "≥ 3 connections". */
    public static final int ACTIVATION_MIN_CONNECTIONS = 3;

    /**
     * Feed click-through inputs for a window: {@code post_impression} count, the {@code post_opened} events whose
     * origin is the feed, and the distinct canonical actors who saw an impression.
     *
     * <p>The origin property is {@code from} in {@code packages/analytics-events} and {@code source} in
     * {@code EVENT_SCHEMA.md} §3.3; both are read, so the number does not depend on which client sent it.
     * {@code post_opened} carries no {@code feedKind}, so this cannot be split per feed and is not.
     */
    @Transactional(readOnly = true)
    public FeedClickThrough feedClickThrough(Instant from, Instant to) {
        return jdbc.queryForObject("""
                        SELECT count(*) FILTER (WHERE e.name = ?)                                   AS impressions,
                               count(*) FILTER (WHERE e.name = ?
                                   AND lower(coalesce(e.properties ->> 'from',
                                                      e.properties ->> 'source')) = 'feed')        AS opens,
                               count(DISTINCT %s) FILTER (WHERE e.name = ?)                         AS actors
                          FROM %s
                         WHERE e.occurred_at >= ? AND e.occurred_at < ?
                           AND e.name IN (?, ?)
                        """.formatted(ACTOR, canonicalEvents()),
                (rs, rowNum) -> new FeedClickThrough(
                        rs.getLong("impressions"), rs.getLong("opens"), rs.getInt("actors")),
                AnalyticsEventName.POST_IMPRESSION.wireName(),
                AnalyticsEventName.POST_OPENED.wireName(),
                AnalyticsEventName.POST_IMPRESSION.wireName(),
                Timestamp.from(from), Timestamp.from(to),
                AnalyticsEventName.POST_IMPRESSION.wireName(),
                AnalyticsEventName.POST_OPENED.wireName());
    }

    /**
     * Session time for a window, from {@code session_ended.durationMs} ({@code EVENT_SCHEMA.md} §3.1).
     *
     * <p>A duration that is not a non-negative integer, or is longer than {@link #MAX_SESSION_MS}, is excluded and
     * counted rather than clamped: a 30-hour "session" is an app that never sent its end event, and clamping it to
     * the cap would still add hours nobody spent. {@code excluded} lets a reader see how much was dropped.
     */
    @Transactional(readOnly = true)
    public SessionTime sessionTime(Instant from, Instant to) {
        return jdbc.queryForObject("""
                        WITH s AS (
                            SELECT %s AS k,
                                   CASE WHEN e.properties ->> 'durationMs' ~ '^[0-9]{1,12}$'
                                        THEN (e.properties ->> 'durationMs')::bigint END AS ms
                              FROM %s
                             WHERE e.occurred_at >= ? AND e.occurred_at < ?
                               AND e.name = ?
                               AND e.actor_key IS NOT NULL
                        )
                        SELECT coalesce(sum(ms) FILTER (WHERE ms <= ?), 0)      AS total_ms,
                               count(*) FILTER (WHERE ms <= ?)                   AS sessions,
                               count(DISTINCT k) FILTER (WHERE ms <= ?)          AS actors,
                               count(*) FILTER (WHERE ms IS NULL OR ms > ?)      AS excluded
                          FROM s
                        """.formatted(ACTOR, canonicalEvents()),
                (rs, rowNum) -> new SessionTime(rs.getLong("total_ms"), rs.getLong("sessions"),
                        rs.getInt("actors"), rs.getLong("excluded")),
                Timestamp.from(from), Timestamp.from(to),
                AnalyticsEventName.SESSION_ENDED.wireName(),
                MAX_SESSION_MS, MAX_SESSION_MS, MAX_SESSION_MS, MAX_SESSION_MS);
    }

    /** Twelve hours. Longer is an instrumentation fault, not a session. */
    public static final long MAX_SESSION_MS = 12L * 60 * 60 * 1000;

    /**
     * Served feed items per source for a window, from {@code feed_impression.sources[]} ({@code EVENT_SCHEMA.md}
     * §3.3), unnested.
     *
     * <p>One row per source (as reported, upper-cased) plus a total row whose {@code source} is null — a grouping
     * set, so the total's distinct-actor count is exact rather than a sum of per-source counts. An event whose
     * {@code sources} is missing or not an array contributes nothing; a null element is skipped.
     */
    @Transactional(readOnly = true)
    public List<SourceCount> feedComposition(Instant from, Instant to) {
        return jdbc.query("""
                        WITH f AS (
                            SELECT %s AS k, upper(s.src) AS src
                              FROM %s
                             CROSS JOIN LATERAL jsonb_array_elements_text(
                                   CASE WHEN jsonb_typeof(e.properties -> 'sources') = 'array'
                                        THEN e.properties -> 'sources' ELSE '[]'::jsonb END) AS s(src)
                             WHERE e.occurred_at >= ? AND e.occurred_at < ?
                               AND e.name = ?
                               AND e.actor_key IS NOT NULL
                               AND s.src IS NOT NULL
                        )
                        SELECT src, count(*) AS items, count(DISTINCT k) AS actors
                          FROM f
                         GROUP BY GROUPING SETS ((src), ())
                        """.formatted(ACTOR, canonicalEvents()),
                (rs, rowNum) -> new SourceCount(rs.getString("src"), rs.getLong("items"), rs.getInt("actors")),
                Timestamp.from(from), Timestamp.from(to), AnalyticsEventName.FEED_IMPRESSION.wireName());
    }

    /**
     * Weighted video watch time for a window. The weighting is {@code MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER}'s:
     * per (session, item) the largest reported {@code watchedMs} capped at {@link #MAX_VIDEO_VIEW_MS}, halved when the
     * view's {@code video_started} reported {@code autoplay = true}. A {@code watchedMs} that is not a non-negative
     * integer is ignored; a view with none contributes nothing.
     */
    @Transactional(readOnly = true)
    public Optional<VideoWatch> videoWatch(Instant from, Instant to) {
        List<VideoWatch> rows = jdbc.query("""
                        WITH v AS (
                            SELECT %s AS k,
                                   coalesce(e.session_id::text, '') AS sid,
                                   e.properties ->> 'itemId' AS item,
                                   e.name AS name,
                                   CASE WHEN e.properties ->> 'watchedMs' ~ '^[0-9]{1,12}$'
                                        THEN (e.properties ->> 'watchedMs')::bigint END AS ms,
                                   lower(coalesce(e.properties ->> 'autoplay', '')) = 'true' AS autoplay
                              FROM %s
                             WHERE e.occurred_at >= ? AND e.occurred_at < ?
                               AND e.name IN (?, ?, ?, ?, ?, ?)
                               AND e.actor_key IS NOT NULL
                               AND e.properties ->> 'itemId' IS NOT NULL
                        ), views AS (
                            SELECT k, sid, item,
                                   max(ms) AS watched,
                                   coalesce(bool_or(autoplay) FILTER (WHERE name = ?), false) AS autoplay
                              FROM v
                             GROUP BY k, sid, item
                        )
                        SELECT coalesce(sum(least(watched, ?) * CASE WHEN autoplay THEN 0.5 ELSE 1.0 END)
                                        FILTER (WHERE watched IS NOT NULL), 0) AS weighted_ms,
                               count(*) FILTER (WHERE watched IS NOT NULL)          AS views,
                               count(DISTINCT k) FILTER (WHERE watched IS NOT NULL) AS viewers
                          FROM views
                        """.formatted(ACTOR, canonicalEvents()),
                (rs, rowNum) -> new VideoWatch(rs.getBigDecimal("weighted_ms"), rs.getLong("views"),
                        rs.getInt("viewers")),
                Timestamp.from(from), Timestamp.from(to),
                AnalyticsEventName.VIDEO_STARTED.wireName(),
                AnalyticsEventName.VIDEO_25_PERCENT.wireName(),
                AnalyticsEventName.VIDEO_50_PERCENT.wireName(),
                AnalyticsEventName.VIDEO_75_PERCENT.wireName(),
                AnalyticsEventName.VIDEO_COMPLETED.wireName(),
                AnalyticsEventName.VIDEO_SKIPPED.wireName(),
                AnalyticsEventName.VIDEO_STARTED.wireName(),
                MAX_VIDEO_VIEW_MS);
        return rows.stream().findFirst();
    }

    /** Ten minutes. The most one view of one item contributes to weighted watch time. */
    public static final long MAX_VIDEO_VIEW_MS = 10L * 60 * 1000;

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

    /** Cumulative funnel counts for one registration cohort. */
    public record ActivationFunnel(int registered, int onboarded, int connected, int activated) {
    }

    /** @param actors distinct canonical actors with at least one impression */
    public record FeedClickThrough(long impressions, long feedOpens, int actors) {
    }

    /** @param excluded {@code session_ended} rows whose duration was missing, malformed or over the cap */
    public record SessionTime(long totalMs, long sessions, int actors, long excluded) {
    }

    /** @param source the reported source, upper-cased; null on the total row */
    public record SourceCount(String source, long items, int actors) {
    }

    /** @param weightedMs Σ weighted, capped watch time; {@code viewers} distinct canonical actors with a view */
    public record VideoWatch(BigDecimal weightedMs, long views, int viewers) {
    }

    public record StoredMetric(BigDecimal value, Integer sampleSize) {

        public boolean clearsMinimumBucket() {
            // A null sample size means the metric is not actor-scoped (a raw event count, for instance),
            // so there is no bucket to be too small. Treated as clearing rather than as failing, because
            // refusing a total event count for "too few actors" would be nonsense.
            return sampleSize == null || sampleSize >= MetricKey.MINIMUM_BUCKET_SIZE;
        }
    }

}
