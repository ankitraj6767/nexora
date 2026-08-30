package com.nexora.analytics.domain;

import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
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
import java.util.List;

/**
 * The nightly rollup. Writes {@code analytics_daily_metric} and {@code analytics_cohort}.
 *
 * <h2>What this replaces</h2>
 * {@code AdminDashboardService} computes its figures live from {@code identity_user} and says so in a
 * {@code caveats} field, because — in its own words — "nothing writes to them, so reading them would
 * produce a dashboard of zeroes that looks like a platform with no users". That was the honest choice at
 * the time. This is the worker it named as the migration path.
 *
 * <p>Note what is deliberately <em>not</em> done here: the live queries in {@code AdminDashboardService}
 * are left alone. Its own comment explains why they should be deleted rather than kept as a fallback once
 * this exists — two sources for one number is how a dashboard comes to disagree with itself — but doing
 * that in the same change would leave the dashboard reading a table with no history in it. The correct
 * sequence is: write for a while, then cut over, then delete. Recorded in {@code TODO.md}.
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

    private static final BigDecimal THOUSAND = BigDecimal.valueOf(1000);
    private static final BigDecimal HUNDRED = BigDecimal.valueOf(100);

    /** Scale for the stored numeric. The column is {@code numeric(18,4)}. */
    private static final int SCALE = 4;

    private final AnalyticsMetricStore metrics;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public DailyMetricsWorker(AnalyticsMetricStore metrics,
                              Clock clock,
                              ObjectProvider<MeterRegistry> meters) {
        this.metrics = metrics;
        this.clock = clock;
        this.meters = meters;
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
            log.info("Analytics cohort rollup wrote {} point(s)", written);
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

        metrics.writeMetric(day, MetricKey.WAU, "all",
                BigDecimal.valueOf(windowActors(day, 7)), windowActors(day, 7));
        metrics.writeMetric(day, MetricKey.MAU, "all",
                BigDecimal.valueOf(windowActors(day, 30)), windowActors(day, 30));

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

        // ------------------------------------------------------------------ dimensioned
        writeNotificationCtr(day, from, to);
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
