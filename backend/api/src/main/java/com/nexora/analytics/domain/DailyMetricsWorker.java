package com.nexora.analytics.domain;

import com.nexora.analytics.api.AccountStateSnapshots;
import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.infrastructure.AccountStateSnapshotStore;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.platform.metrics.DailyVolumeSource;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/**
 * The nightly rollup. Writes {@code analytics_daily_metric} and {@code analytics_cohort}.
 *
 * <h2>What this replaces</h2>
 * {@code AdminDashboardService} computes its figures live from {@code identity_user} and says so in a
 * {@code caveats} field, because — in its own words — "nothing writes to them, so reading them would
 * produce a dashboard of zeroes that looks like a platform with no users". That was the honest choice at
 * the time. This is the worker it named as the migration path.
 *
 * <p>The account figures on that dashboard are account <em>state</em>, not events, so they have their own
 * rollup: {@link #snapshotAccountState()} upserts today's {@code analytics_account_state_daily} row (V1068) on
 * every pass, through {@code identity.api.AccountAdministration}. {@code AdminDashboardService} reads the newest
 * row while it is fresh and computes live only when there is none (or it is stale), and labels each figure with
 * the source it used.
 *
 * <p>Daily volumes — posts, comments, short videos, messages, follows, friendships, reports and moderation
 * decisions — come from the owning modules through {@code platform.metrics.DailyVolumeSource}; see
 * {@link #writeVolumes}.
 *
 * <h2>It recomputes a trailing window, not just yesterday</h2>
 * {@link #RECOMPUTE_DAYS} days. Events arrive late by design — a client queues them offline for up to 24
 * hours, and {@code EventIngestService.MAX_BACKDATE} accepts up to 48 — so a job that only ever computed
 * yesterday would permanently undercount every day by whatever arrived after it ran. The relationship is
 * an invariant: the recompute window must exceed the accepted backdate, or an event can be accepted into a
 * day that will never be recomputed. {@code DailyMetricsWorkerTest} asserts it.
 *
 * <p>This is why every write is an upsert. Recomputing a day has to overwrite it, not add to it.
 *
 * <h2>No lock, on purpose</h2>
 * Two {@code workers} instances will both run this. There is no distributed scheduler lock in this system,
 * and adding one for a job whose output is a pure function of the event table would be the wrong fix: the
 * upsert makes a concurrent or repeated run produce the same rows. The cost is a duplicated scan, which is
 * cheap relative to the operational weight of a correctly-implemented lease.
 */
@Component
@ConditionalOnProperty(name = "nexora.analytics.rollup.enabled", matchIfMissing = true)
public class DailyMetricsWorker {

    private static final Logger log = LoggerFactory.getLogger(DailyMetricsWorker.class);

    /**
     * How many trailing days are recomputed on each run.
     *
     * <p>Three. Must be greater than {@code EventIngestService.MAX_BACKDATE} expressed in days (2), so
     * that no accepted event can land in a day that has stopped being recomputed.
     */
    public static final int RECOMPUTE_DAYS = 3;

    /** The retention offsets computed for each cohort. D1, D7 and D30, per {@code PRD.md} §8. */
    private static final List<Integer> COHORT_OFFSETS = List.of(1, 7, 30);

    /** How many days of cohorts are revisited. 31 so a D30 point is filled in when it matures. */
    private static final int COHORT_LOOKBACK_DAYS = 31;

    /**
     * The newest cohort whose activation window has closed is {@code today - ACTIVATION_LAG_DAYS}: a registration
     * at 23:59 on day D has until D+8 00:00, and today's partial day must not count as closed.
     */
    static final int ACTIVATION_LAG_DAYS = AnalyticsMetricStore.ACTIVATION_WINDOW_DAYS + 1;

    private static final BigDecimal THOUSAND = BigDecimal.valueOf(1000);
    private static final BigDecimal MS_PER_MINUTE = BigDecimal.valueOf(60_000);
    private static final BigDecimal HUNDRED = BigDecimal.valueOf(100);

    /** Scale for the stored numeric. The column is {@code numeric(18,4)}. */
    private static final int SCALE = 4;

    /** Which rollup metric each owning module's daily count is written under. */
    static final Map<DailyVolumeSource.Measure, MetricKey> VOLUME_METRICS = volumeMetrics();

    private final AnalyticsMetricStore metrics;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;
    private final List<DailyVolumeSource> volumeSources;
    /** Null only in the event-metrics-only test constructor. */
    private final AccountAdministration accounts;
    private final AccountStateSnapshotStore snapshots;

    /** Event-derived metrics only: no volume sources, no account-state snapshot. */
    public DailyMetricsWorker(AnalyticsMetricStore metrics,
                              Clock clock,
                              ObjectProvider<MeterRegistry> meters) {
        this(metrics, clock, meters, List.of(), null, null);
    }

    /**
     * @param volumeSources every module's {@link DailyVolumeSource}; a measure with no source is not written at all
     *                      (never written as zero)
     * @param accounts      identity's aggregate port, for the account-state snapshot (V1068)
     */
    public DailyMetricsWorker(AnalyticsMetricStore metrics,
                              Clock clock,
                              ObjectProvider<MeterRegistry> meters,
                              List<DailyVolumeSource> volumeSources,
                              AccountAdministration accounts,
                              AccountStateSnapshotStore snapshots) {
        this.metrics = metrics;
        this.clock = clock;
        this.meters = meters;
        this.volumeSources = volumeSources == null ? List.of() : List.copyOf(volumeSources);
        this.accounts = accounts;
        this.snapshots = snapshots;
    }

    @org.springframework.beans.factory.annotation.Autowired
    public DailyMetricsWorker(AnalyticsMetricStore metrics,
                              Clock clock,
                              ObjectProvider<MeterRegistry> meters,
                              ObjectProvider<DailyVolumeSource> volumeSources,
                              ObjectProvider<AccountAdministration> accounts,
                              AccountStateSnapshotStore snapshots) {
        this(metrics, clock, meters, volumeSources.orderedStream().toList(), accounts.getIfAvailable(), snapshots);
    }

    private static Map<DailyVolumeSource.Measure, MetricKey> volumeMetrics() {
        Map<DailyVolumeSource.Measure, MetricKey> map = new EnumMap<>(DailyVolumeSource.Measure.class);
        map.put(DailyVolumeSource.Measure.POSTS, MetricKey.POSTS_CREATED);
        map.put(DailyVolumeSource.Measure.COMMENTS, MetricKey.COMMENTS_CREATED);
        map.put(DailyVolumeSource.Measure.SHORT_VIDEOS, MetricKey.SHORT_VIDEOS_CREATED);
        map.put(DailyVolumeSource.Measure.MESSAGES, MetricKey.MESSAGES_SENT);
        map.put(DailyVolumeSource.Measure.REPORTS, MetricKey.REPORTS_FILED);
        map.put(DailyVolumeSource.Measure.MODERATION_DECISIONS, MetricKey.MODERATION_DECISIONS);
        map.put(DailyVolumeSource.Measure.FOLLOWS, MetricKey.FOLLOWS_CREATED);
        map.put(DailyVolumeSource.Measure.FRIENDSHIPS, MetricKey.FRIENDSHIPS_CREATED);
        return java.util.Collections.unmodifiableMap(map);
    }

    /**
     * Runs the rollup.
     *
     * <p>Hourly rather than nightly, and the interval is worth explaining. A once-a-day job that fails has
     * a 24-hour hole and no second chance until tomorrow; the same job run hourly is self-healing, because
     * the next run recomputes the same days. Since the computation is idempotent, frequency costs only
     * scan time. It still only ever touches the trailing window, so this is not "hourly metrics" — the
     * grain remains a day.
     */
    @Scheduled(fixedDelayString = "${nexora.analytics.rollup.interval-ms:3600000}",
            initialDelayString = "${nexora.analytics.rollup.initial-delay-ms:120000}")
    public void rollUp() {
        try {
            LocalDate today = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
            int daysComputed = 0;
            for (int offset = 0; offset < RECOMPUTE_DAYS; offset++) {
                computeDay(today.minusDays(offset));
                daysComputed++;
            }
            log.info("Analytics rollup recomputed {} day(s) ending {}", daysComputed, today);
            count("nexora.analytics.rollup.days", daysComputed);
        } catch (RuntimeException e) {
            // Never let the scheduler thread die. A dead rollup is silent, and its symptom is a dashboard
            // that stops moving — which reads as a quiet product rather than as a broken job.
            log.error("Analytics rollup pass failed", e);
        }
        // Separately guarded: a failed event scan must not cost the dashboard its account snapshot, nor the reverse.
        snapshotAccountState();
    }

    /**
     * Upserts today's account-state row (V1068) from {@code identity.api.AccountAdministration.totals}.
     *
     * <p>The same port and the same instant-relative windows the dashboard's live path uses, so reading the snapshot
     * instead changes where a figure comes from and never what it means. Taken at the pass's own instant; each pass
     * overwrites today's row, so the last pass of a day is what remains as that day's history.
     *
     * @return whether a snapshot was written
     */
    boolean snapshotAccountState() {
        if (accounts == null || snapshots == null) {
            return false;
        }
        try {
            Instant now = clock.instant();
            AccountAdministration.AccountTotals totals = accounts.totals(now);
            snapshots.upsert(new AccountStateSnapshots.Snapshot(
                    LocalDate.ofInstant(now, ZoneOffset.UTC),
                    now,
                    totals.total(),
                    totals.byState(),
                    totals.registeredLast24h(),
                    totals.registeredLast7d(),
                    totals.activeLast24h(),
                    totals.activeLast7d(),
                    totals.activeLast30d(),
                    totals.staffAccounts()));
            count("nexora.analytics.rollup.account-state", 1);
            return true;
        } catch (RuntimeException e) {
            // The dashboard falls back to live figures when the newest snapshot goes stale, so a failure here costs
            // freshness, not correctness. Logged at error because a snapshot that stops is otherwise invisible.
            log.error("Account-state snapshot failed", e);
            return false;
        }
    }

    /**
     * Recomputes the cohort table.
     *
     * <p>Separate from the daily metrics and much less frequent: a cohort's D30 point cannot be known
     * until 30 days after the cohort, so this revisits a month of history rather than three days. Daily is
     * enough — a retention curve does not move within a day.
     */
    @Scheduled(fixedDelayString = "${nexora.analytics.cohort.interval-ms:86400000}",
            initialDelayString = "${nexora.analytics.cohort.initial-delay-ms:300000}")
    public void rollUpCohorts() {
        try {
            LocalDate today = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
            int written = 0;
            for (int back = 1; back <= COHORT_LOOKBACK_DAYS; back++) {
                LocalDate cohortDate = today.minusDays(back);
                int size = metrics.cohortSize(cohortDate);
                if (size == 0) {
                    continue;
                }
                for (int offset : COHORT_OFFSETS) {
                    // Do not write a retention point for a window that has not closed yet. A D30 figure
                    // computed on day 5 is not a low number, it is a meaningless one — and once written it
                    // is indistinguishable from a real one on a chart.
                    if (cohortDate.plusDays(offset).isAfter(today.minusDays(1))) {
                        continue;
                    }
                    metrics.writeCohort(cohortDate, offset, size,
                            metrics.cohortRetained(cohortDate, offset));
                    written++;
                }
            }
            int activation = rollUpActivation(today);
            log.info("Analytics cohort rollup wrote {} point(s) and {} activation cohort(s)", written, activation);
            count("nexora.analytics.rollup.cohort-points", written);
        } catch (RuntimeException e) {
            log.error("Analytics cohort rollup failed", e);
        }
    }

    /** Computes and stores every metric for one UTC day. */
    private void computeDay(LocalDate day) {
        Instant from = day.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant to = day.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();

        // ------------------------------------------------------------------ audience
        int dau = metrics.distinctActors(from, to);
        metrics.writeMetric(day, MetricKey.DAU, "all", BigDecimal.valueOf(dau), dau);

        int wau = windowActors(day, 7);
        metrics.writeMetric(day, MetricKey.WAU, "all", BigDecimal.valueOf(wau), wau);
        int mau = windowActors(day, 30);
        metrics.writeMetric(day, MetricKey.MAU, "all", BigDecimal.valueOf(mau), mau);
        // Stickiness. sample_size is the DAU — the smaller of the two populations — so the read surface refuses the
        // ratio on exactly the days it refuses DAU.
        metrics.writeMetric(day, MetricKey.DAU_MAU_RATIO, "all",
                ratio(BigDecimal.valueOf(dau), BigDecimal.valueOf(mau), BigDecimal.ONE), dau);

        // ------------------------------------------------------------------ volume
        writeVolumes(day, from, to, dau);

        // ------------------------------------------------------------------ engagement
        long meaningful = metrics.countEvents(from, to,
                AnalyticsEventName.COMMENT_CREATED,
                AnalyticsEventName.MESSAGE_SENT,
                AnalyticsEventName.FRIEND_REQUEST_ACCEPTED,
                AnalyticsEventName.COMMUNITY_POST_CREATED);
        metrics.writeMetric(day, MetricKey.MEANINGFUL_INTERACTIONS, "all",
                BigDecimal.valueOf(meaningful), dau);
        metrics.writeMetric(day, MetricKey.MEANINGFUL_INTERACTIONS_PER_DAU, "all",
                ratio(BigDecimal.valueOf(meaningful), BigDecimal.valueOf(dau), BigDecimal.ONE), dau);

        long impressions = metrics.countEvents(from, to, AnalyticsEventName.POST_IMPRESSION);
        metrics.writeMetric(day, MetricKey.POST_IMPRESSIONS, "all",
                BigDecimal.valueOf(impressions), dau);

        long composerOpened = metrics.countEvents(from, to, AnalyticsEventName.COMPOSER_OPENED);
        long postsCreated = metrics.countEvents(from, to, AnalyticsEventName.POST_CREATED);
        metrics.writeMetric(day, MetricKey.POST_SUCCESS_RATE, "all",
                ratio(BigDecimal.valueOf(postsCreated), BigDecimal.valueOf(composerOpened),
                        BigDecimal.ONE), dau);

        long uploadsStarted = metrics.countEvents(from, to, AnalyticsEventName.MEDIA_UPLOAD_STARTED);
        long uploadsCompleted = metrics.countEvents(from, to, AnalyticsEventName.MEDIA_UPLOAD_COMPLETED);
        metrics.writeMetric(day, MetricKey.UPLOAD_SUCCESS_RATE, "all",
                ratio(BigDecimal.valueOf(uploadsCompleted), BigDecimal.valueOf(uploadsStarted),
                        BigDecimal.ONE), dau);

        // ------------------------------------------------------------------ counter-metrics
        long hides = metrics.countEvents(from, to,
                AnalyticsEventName.POST_HIDDEN, AnalyticsEventName.POST_NOT_INTERESTED);
        metrics.writeMetric(day, MetricKey.HIDE_RATE_PER_1K, "all",
                ratio(BigDecimal.valueOf(hides), BigDecimal.valueOf(impressions), THOUSAND), dau);

        long reports = metrics.countEvents(from, to, AnalyticsEventName.REPORT_SUBMITTED);
        metrics.writeMetric(day, MetricKey.REPORT_RATE_PER_1K, "all",
                ratio(BigDecimal.valueOf(reports), BigDecimal.valueOf(impressions), THOUSAND), dau);

        long blocks = metrics.countEvents(from, to, AnalyticsEventName.USER_BLOCKED);
        metrics.writeMetric(day, MetricKey.BLOCK_RATE_PER_100_DAU, "all",
                ratio(BigDecimal.valueOf(blocks), BigDecimal.valueOf(dau), HUNDRED), dau);

        long disables = metrics.countEvents(from, to,
                AnalyticsEventName.NOTIFICATION_CATEGORY_DISABLED);
        long received = metrics.countEvents(from, to, AnalyticsEventName.NOTIFICATION_RECEIVED);
        metrics.writeMetric(day, MetricKey.NOTIFICATION_DISABLE_RATE_PER_1K, "all",
                ratio(BigDecimal.valueOf(disables), BigDecimal.valueOf(received), THOUSAND), dau);

        // ------------------------------------------------------------------ feed and time
        // Feed CTR: post_opened from the feed per post_impression. sample_size is the distinct actors who saw an
        // impression, so a day where a handful of people scrolled is refused rather than charted.
        AnalyticsMetricStore.FeedClickThrough feed = metrics.feedClickThrough(from, to);
        metrics.writeMetric(day, MetricKey.FEED_CTR, "all",
                ratio(BigDecimal.valueOf(feed.feedOpens()), BigDecimal.valueOf(feed.impressions()),
                        BigDecimal.ONE), feed.actors());

        // Reported foreground duration per contributing distinct account. Context only (PRD §8.3).
        // Current consented web producer measures focused/visible document intervals, not complete session time.
        // Malformed events or durations above twelve hours are excluded; overlapping tabs/devices are not deduplicated.
        // The empty input writes a zero with zero sample size, withheld by the aggregate reader.
        AnalyticsMetricStore.SessionTime sessions = metrics.sessionTime(from, to);
        metrics.writeMetric(day, MetricKey.TIME_SPENT_MINUTES_PER_ACTOR, "all",
                ratio(BigDecimal.valueOf(sessions.totalMs()),
                        MS_PER_MINUTE.multiply(BigDecimal.valueOf(sessions.actors())), BigDecimal.ONE),
                sessions.actors());

        // ------------------------------------------------------------------ dimensioned
        writeNotificationCtr(day, from, to);
        writeFeedComposition(day, from, to);
        writeVideoWatch(day, from, to);
    }

    /**
     * Daily volumes from the owning modules, and the per-active-account ratios built on them.
     *
     * <h2>Why the owning modules and not analytics events</h2>
     * {@code post_created}, {@code comment_created} and {@code message_sent} are consent-gated, so a count of them
     * tracks consent rates as much as activity — an opt-in region would chart as nearly silent. The rows themselves
     * are complete. Each module counts its own table ({@link DailyVolumeSource}), so {@code analytics} reads no
     * other module's table, and what crosses is a single integer: never an id, an author or a body.
     *
     * <h2>What is and is not written</h2>
     * A raw count has {@code sample_size} null — it is not actor-scoped, so the minimum-bucket rule has nothing to
     * refuse (see {@code MetricPoint}). The per-DAU ratios carry the DAU as their sample size and so are refused on
     * a day with fewer than {@link MetricKey#MINIMUM_BUCKET_SIZE} active accounts. A measure whose source is missing
     * or failed is not written at all: a zero would chart as "nobody posted", which is a claim, where a gap is the
     * truth.
     *
     * @return the counts written, by measure; package-visible for tests
     */
    Map<DailyVolumeSource.Measure, Long> writeVolumes(LocalDate day, Instant from, Instant to, int dau) {
        Map<DailyVolumeSource.Measure, Long> counts = new EnumMap<>(DailyVolumeSource.Measure.class);
        for (DailyVolumeSource source : volumeSources) {
            for (DailyVolumeSource.Measure measure : source.measures()) {
                if (counts.containsKey(measure)) {
                    // Two modules claiming one measure is a wiring bug; the first is kept rather than summed,
                    // because summing would double-count if both read the same table.
                    log.warn("Two volume sources claim {}; keeping the first", measure);
                    continue;
                }
                try {
                    counts.put(measure, Math.max(0, source.count(measure, from, to)));
                } catch (RuntimeException e) {
                    log.error("Volume source for {} failed on {}", measure, day, e);
                }
            }
        }
        counts.forEach((measure, count) -> {
            MetricKey key = VOLUME_METRICS.get(measure);
            if (key != null) {
                metrics.writeMetric(day, key, "all", BigDecimal.valueOf(count), null);
            }
        });
        writePerDau(day, MetricKey.POSTS_PER_DAU, counts.get(DailyVolumeSource.Measure.POSTS), dau);
        writePerDau(day, MetricKey.COMMENTS_PER_DAU, counts.get(DailyVolumeSource.Measure.COMMENTS), dau);
        writePerDau(day, MetricKey.MESSAGES_PER_DAU, counts.get(DailyVolumeSource.Measure.MESSAGES), dau);
        return counts;
    }

    private void writePerDau(LocalDate day, MetricKey metric, Long count, int dau) {
        if (count == null) {
            return;
        }
        metrics.writeMetric(day, metric, "all", perActor(count, dau), dau);
    }

    /**
     * {@code count ÷ actors} at the stored scale, zero when there were no actors. Package-visible so the ratio can be
     * tested without a store.
     */
    static BigDecimal perActor(long count, int actors) {
        return ratio(BigDecimal.valueOf(count), BigDecimal.valueOf(actors), BigDecimal.ONE);
    }

    /** The composition dimensions, in the order they are written. {@code other} collects anything unrecognised. */
    static final List<String> COMPOSITION_SOURCES =
            List.of("follow", "friend", "community", "page", "recommendation", "other");

    /**
     * Feed composition share: each source's share of the day's served feed items, and the followed share
     * ({@code FOLLOW + FRIEND}) under {@code all} — the §8.1 floor.
     *
     * <p>Every dimension carries the same {@code sample_size}, the distinct actors who reported any impression, so the
     * read surface's minimum-bucket rule refuses a quiet day's composition whole rather than a source at a time — the
     * same rule the notification CTR follows per category. A day with no impressions writes nothing: a share of
     * nothing is not zero, and writing zeros would chart as a feed with no followed content.
     */
    void writeFeedComposition(LocalDate day, Instant from, Instant to) {
        List<AnalyticsMetricStore.SourceCount> rows = metrics.feedComposition(from, to);
        long total = 0;
        int actors = 0;
        java.util.Map<String, Long> bySource = new java.util.LinkedHashMap<>();
        COMPOSITION_SOURCES.forEach(source -> bySource.put(source, 0L));
        for (AnalyticsMetricStore.SourceCount row : rows) {
            if (row.source() == null) {
                total = row.items();
                actors = row.actors();
                continue;
            }
            bySource.merge(compositionSource(row.source()), row.items(), Long::sum);
        }
        if (total == 0) {
            return;
        }
        BigDecimal denominator = BigDecimal.valueOf(total);
        long followed = bySource.get("follow") + bySource.get("friend");
        metrics.writeMetric(day, MetricKey.FEED_COMPOSITION_SHARE, "all",
                ratio(BigDecimal.valueOf(followed), denominator, BigDecimal.ONE), actors);
        for (java.util.Map.Entry<String, Long> source : bySource.entrySet()) {
            metrics.writeMetric(day, MetricKey.FEED_COMPOSITION_SHARE, source.getKey(),
                    ratio(BigDecimal.valueOf(source.getValue()), denominator, BigDecimal.ONE), actors);
        }
    }

    /** The composition dimension a reported source counts under. */
    static String compositionSource(String reported) {
        return switch (reported == null ? "" : reported.strip().toUpperCase(java.util.Locale.ROOT)) {
            case "FOLLOW" -> "follow";
            case "FRIEND" -> "friend";
            case "COMMUNITY" -> "community";
            case "PAGE" -> "page";
            case "RECOMMENDED", "RECOMMENDATION" -> "recommendation";
            default -> "other";
        };
    }

    /**
     * Weighted video watch time (see {@link MetricKey#WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER} for the weighting).
     * {@code sample_size} is the distinct viewers; a day with no views writes zeros over a zero sample, which the read
     * surface refuses like any small bucket.
     */
    void writeVideoWatch(LocalDate day, Instant from, Instant to) {
        AnalyticsMetricStore.VideoWatch watch = metrics.videoWatch(from, to)
                .orElse(new AnalyticsMetricStore.VideoWatch(BigDecimal.ZERO, 0, 0));
        BigDecimal minutes = watch.weightedMs() == null ? BigDecimal.ZERO
                : watch.weightedMs().divide(MS_PER_MINUTE, SCALE, RoundingMode.HALF_UP);
        metrics.writeMetric(day, MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER, "all",
                ratio(minutes, BigDecimal.valueOf(watch.viewers()), BigDecimal.ONE), watch.viewers());
        metrics.writeMetric(day, MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER, "total_minutes",
                minutes.setScale(SCALE, RoundingMode.HALF_UP), watch.viewers());
    }

    /**
     * Activation per registration cohort, for every cohort whose 7-day window has closed within the cohort
     * lookback.
     *
     * <p>Keyed on the cohort date, like {@code analytics_cohort}, so a point is the fate of the accounts that
     * registered that day. Revisited daily across {@link #COHORT_LOOKBACK_DAYS}, which is what absorbs late
     * events: an event for the last day of a window accepted 48 hours late lands before the next pass.
     *
     * <p>{@code sample_size} is the cohort size for every dimension, so the read surface's minimum-bucket rule
     * refuses a small cohort's funnel whole rather than a step at a time.
     *
     * @return cohorts written
     */
    int rollUpActivation(LocalDate today) {
        int written = 0;
        for (int back = ACTIVATION_LAG_DAYS; back <= COHORT_LOOKBACK_DAYS; back++) {
            LocalDate cohortDate = today.minusDays(back);
            AnalyticsMetricStore.ActivationFunnel funnel = metrics.activationFunnel(cohortDate);
            if (funnel.registered() == 0) {
                continue;
            }
            BigDecimal cohort = BigDecimal.valueOf(funnel.registered());
            metrics.writeMetric(cohortDate, MetricKey.ACTIVATION_RATE, "all",
                    ratio(BigDecimal.valueOf(funnel.activated()), cohort, BigDecimal.ONE), funnel.registered());
            metrics.writeMetric(cohortDate, MetricKey.ACTIVATION_RATE, "step_onboarded",
                    ratio(BigDecimal.valueOf(funnel.onboarded()), cohort, BigDecimal.ONE), funnel.registered());
            metrics.writeMetric(cohortDate, MetricKey.ACTIVATION_RATE, "step_connected",
                    ratio(BigDecimal.valueOf(funnel.connected()), cohort, BigDecimal.ONE), funnel.registered());
            written++;
        }
        return written;
    }

    /**
     * Notification click-through, per category.
     *
     * <p>Dimensioned because an aggregate CTR is close to useless: a security alert and a "somebody liked
     * your post" have completely different expected rates, and their blend moves whenever the mix of
     * notifications changes rather than when anything about the product does.
     *
     * <p>{@code sample_size} carries the distinct-actor count for the category, so the read surface can
     * refuse a category with too few actors behind it rather than exposing a rate derived from a handful
     * of people.
     */
    private void writeNotificationCtr(LocalDate day, Instant from, Instant to) {
        List<AnalyticsMetricStore.DimensionCount> received =
                metrics.countByProperty(from, to, AnalyticsEventName.NOTIFICATION_RECEIVED, "category");
        List<AnalyticsMetricStore.DimensionCount> opened =
                metrics.countByProperty(from, to, AnalyticsEventName.NOTIFICATION_OPENED, "category");

        for (AnalyticsMetricStore.DimensionCount category : received) {
            long openedCount = opened.stream()
                    .filter(row -> row.dimension().equals(category.dimension()))
                    .mapToLong(AnalyticsMetricStore.DimensionCount::total)
                    .findFirst()
                    .orElse(0);
            metrics.writeMetric(day, MetricKey.NOTIFICATION_CTR, category.dimension(),
                    ratio(BigDecimal.valueOf(openedCount), BigDecimal.valueOf(category.total()),
                            BigDecimal.ONE),
                    category.actors());
        }
    }

    private int windowActors(LocalDate day, int days) {
        Instant to = day.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant from = day.minusDays(days - 1L).atStartOfDay(ZoneOffset.UTC).toInstant();
        return metrics.distinctActors(from, to);
    }

    /**
     * {@code numerator ÷ denominator × multiplier}, or zero when the denominator is zero.
     *
     * <p>Zero rather than null for an empty denominator. Both are defensible and the choice matters: a
     * null would propagate into "no data" on a chart, which is correct for a day nothing was measured but
     * wrong for a day with no impressions and therefore genuinely no hide rate. Zero is the honest reading
     * of "nothing was hidden because nothing was shown", and the accompanying {@code sample_size} is what
     * tells a reader the day was quiet.
     */
    private static BigDecimal ratio(BigDecimal numerator, BigDecimal denominator,
                                    BigDecimal multiplier) {
        if (denominator.signum() == 0) {
            return BigDecimal.ZERO.setScale(SCALE, RoundingMode.HALF_UP);
        }
        return numerator.multiply(multiplier)
                .divide(denominator, SCALE, RoundingMode.HALF_UP);
    }

    private void count(String metric, int amount) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter(metric).increment(amount);
        }
    }
}
