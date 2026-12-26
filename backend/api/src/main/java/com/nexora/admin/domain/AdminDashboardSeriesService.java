package com.nexora.admin.domain;

import com.nexora.analytics.api.CohortRow;
import com.nexora.analytics.api.DailyMetrics;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.api.MetricPoint;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Optional;

/**
 * Daily series for the admin dashboard, read from the analytics rollups through {@link DailyMetrics}.
 *
 * <h2>Only what DailyMetricsWorker writes</h2>
 * The worker writes {@code dau}, {@code wau}, {@code mau} and {@code dau_mau_ratio}; the D1/D7/D30 cohorts, whose
 * {@code cohort_size} is the count of {@code registration_completed} per day; the event-derived rates; and the daily
 * volumes the owning modules count ({@code posts_created}, {@code comments_created}, {@code short_videos_created},
 * {@code messages_sent}, {@code reports_filed}, {@code moderation_decisions}, {@code follows_created},
 * {@code friendships_created}) with the per-DAU ratios built on them. Each series is served under the name it is
 * stored under; anything else — {@code posts}, say — is a 400 listing what is supported.
 *
 * <h2>Two privacy rules, both borrowed</h2>
 * Metric series carry the analytics minimum-bucket refusal ({@link DailyMetrics#series}). Cohort-derived points —
 * registrations and retention — drop days whose cohort is below {@link MetricKey#MINIMUM_BUCKET_SIZE}, as
 * {@code GET /admin/cohorts} does, and the response counts what was withheld. Retention additionally requires
 * {@code analytics:cohort:read:aggregate}: that permission exists because a single day's cohort at D30 is a narrow
 * slice, and serving the same numbers under the wider {@code analytics:dashboard:read} would undo the narrower grant.
 */
@Service
public class AdminDashboardSeriesService {

    static final int DEFAULT_DAYS = 30;

    /** The analytics read routes' own ceiling, so the dashboard cannot scan more than they can. */
    static final int MAX_DAYS = 92;

    private final DailyMetrics metrics;
    private final Clock clock;

    public AdminDashboardSeriesService(DailyMetrics metrics, Clock clock) {
        this.metrics = metrics;
        this.clock = clock;
    }

    /** What the dashboard can chart, and where each comes from. */
    public enum SeriesMetric {
        DAU("dau", MetricKey.DAU, 0),
        WAU("wau", MetricKey.WAU, 0),
        MAU("mau", MetricKey.MAU, 0),
        NEW_REGISTRATIONS("new_registrations", null, 0),
        REPORT_RATE_PER_1K("report_rate_per_1k", MetricKey.REPORT_RATE_PER_1K, 0),
        ACTIVATION_RATE("activation_rate", MetricKey.ACTIVATION_RATE, 0),
        FEED_CTR("feed_ctr", MetricKey.FEED_CTR, 0),
        TIME_SPENT_MINUTES_PER_ACTOR("time_spent_minutes_per_actor", MetricKey.TIME_SPENT_MINUTES_PER_ACTOR, 0),
        /** FOLLOW + FRIEND share of served feed items: the PRD §8.1 floor. */
        FEED_COMPOSITION_FOLLOWED_SHARE("feed_composition_followed_share", MetricKey.FEED_COMPOSITION_SHARE, 0),
        FEED_COMPOSITION_FOLLOW_SHARE("feed_composition_follow_share", MetricKey.FEED_COMPOSITION_SHARE, 0,
                "follow"),
        FEED_COMPOSITION_FRIEND_SHARE("feed_composition_friend_share", MetricKey.FEED_COMPOSITION_SHARE, 0,
                "friend"),
        FEED_COMPOSITION_COMMUNITY_SHARE("feed_composition_community_share", MetricKey.FEED_COMPOSITION_SHARE, 0,
                "community"),
        FEED_COMPOSITION_PAGE_SHARE("feed_composition_page_share", MetricKey.FEED_COMPOSITION_SHARE, 0, "page"),
        FEED_COMPOSITION_RECOMMENDATION_SHARE("feed_composition_recommendation_share",
                MetricKey.FEED_COMPOSITION_SHARE, 0, "recommendation"),
        WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER("weighted_video_watch_minutes_per_viewer",
                MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER, 0),
        DAU_MAU_RATIO("dau_mau_ratio", MetricKey.DAU_MAU_RATIO, 0),
        // Content and messaging volume: daily counts from the owning modules, not events.
        POSTS_CREATED("posts_created", MetricKey.POSTS_CREATED, 0),
        COMMENTS_CREATED("comments_created", MetricKey.COMMENTS_CREATED, 0),
        SHORT_VIDEOS_CREATED("short_videos_created", MetricKey.SHORT_VIDEOS_CREATED, 0),
        MESSAGES_SENT("messages_sent", MetricKey.MESSAGES_SENT, 0),
        REPORTS_FILED("reports_filed", MetricKey.REPORTS_FILED, 0),
        MODERATION_DECISIONS("moderation_decisions", MetricKey.MODERATION_DECISIONS, 0),
        FOLLOWS_CREATED("follows_created", MetricKey.FOLLOWS_CREATED, 0),
        FRIENDSHIPS_CREATED("friendships_created", MetricKey.FRIENDSHIPS_CREATED, 0),
        POSTS_PER_DAU("posts_per_dau", MetricKey.POSTS_PER_DAU, 0),
        COMMENTS_PER_DAU("comments_per_dau", MetricKey.COMMENTS_PER_DAU, 0),
        MESSAGES_PER_DAU("messages_per_dau", MetricKey.MESSAGES_PER_DAU, 0),
        RETENTION_D1("retention_d1", null, 1),
        RETENTION_D7("retention_d7", null, 7),
        RETENTION_D30("retention_d30", null, 30);

        private final String key;
        private final MetricKey rollup;
        private final int retentionOffset;
        /** Which rollup dimension the series charts. */
        private final String dimension;

        SeriesMetric(String key, MetricKey rollup, int retentionOffset) {
            this(key, rollup, retentionOffset, "all");
        }

        SeriesMetric(String key, MetricKey rollup, int retentionOffset, String dimension) {
            this.key = key;
            this.rollup = rollup;
            this.retentionOffset = retentionOffset;
            this.dimension = dimension;
        }

        public String key() {
            return key;
        }

        boolean isRetention() {
            return retentionOffset > 0;
        }

        static Optional<SeriesMetric> fromKey(String raw) {
            if (raw == null) {
                return Optional.empty();
            }
            String wanted = raw.strip().toLowerCase(Locale.ROOT);
            return Arrays.stream(values()).filter(m -> m.key.equals(wanted)).findFirst();
        }
    }

    @Transactional(readOnly = true)
    public Series series(NexoraPrincipal actor, String metricKey, Integer days) {
        SeriesMetric metric = SeriesMetric.fromKey(metricKey).orElseThrow(() -> NexoraException.validation(
                "metric", "UNKNOWN_METRIC",
                "Supported: " + Arrays.stream(SeriesMetric.values()).map(SeriesMetric::key).toList()
                        + "."));
        if (metric.isRetention() && !actor.hasPermission(Permission.ANALYTICS_COHORT_READ_AGGREGATE)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }

        int window = days == null || days <= 0 ? DEFAULT_DAYS : Math.min(days, MAX_DAYS);
        LocalDate to = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
        LocalDate from = to.minusDays(window - 1L);

        if (metric.rollup != null) {
            List<Point> points = metrics.series(metric.rollup, from, to).stream()
                    .filter(point -> metric.dimension.equals(point.dimension()))
                    .map(point -> new Point(point.date(), point.value(), point.sampleSize()))
                    .toList();
            return new Series(metric.key(), "analytics_daily_metric", from, to, points, 0,
                    rollupCaveats(metric));
        }

        // Every cohort row for a date carries the same cohort_size; registrations read the D1 row, retention its own
        // offset. A cohort date appears only once its D1 window has closed, so the newest days are absent.
        int offset = metric.isRetention() ? metric.retentionOffset : 1;
        List<CohortRow> rows = metrics.cohorts(from, to).stream()
                .filter(row -> row.dayOffset() == offset)
                .toList();
        List<Point> points = rows.stream()
                .filter(row -> row.cohortSize() >= MetricKey.MINIMUM_BUCKET_SIZE)
                .map(row -> new Point(row.cohortDate(),
                        metric.isRetention() ? row.retentionRate() : BigDecimal.valueOf(row.cohortSize()),
                        row.cohortSize()))
                .toList();
        int withheld = rows.size() - points.size();
        return new Series(metric.key(), "analytics_cohort", from, to, points, withheld, List.of(
                metric.isRetention()
                        ? "Retention of the accounts whose registration_completed fell on each date, D" + offset
                                + " after it. A date appears once its D" + offset + " window has closed."
                        : "Accounts whose registration_completed event fell on each date (the cohort size). A date "
                                + "appears once its D1 window has closed, so the last two days are absent.",
                "Dates whose cohort has fewer than " + MetricKey.MINIMUM_BUCKET_SIZE
                        + " accounts are withheld and counted in withheldDays."));
    }

    /** The shared event-derived caveat, plus what is specific to each metric. */
    private static List<String> rollupCaveats(SeriesMetric metric) {
        String shared = "Event-derived: counts accounts that sent analytics events, so accounts without analytics "
                + "consent are under-counted in consent-gated activity. Today's point is partial.";
        String volume = "Counted from the owning tables, not from analytics events, so it is complete regardless of "
                + "analytics consent: rows created that UTC day that still exist (soft-deleted ones included; "
                + "ones removed by account erasure not). Counts only. Today's point is partial.";
        String perDau = "A daily count divided by DAU (distinct accounts with a strictly-necessary analytics event). "
                + "The numerator is complete, the denominator event-derived. Days with fewer than "
                + MetricKey.MINIMUM_BUCKET_SIZE + " active accounts are refused, so the whole window is.";
        return switch (metric) {
            case POSTS_CREATED -> List.of(volume,
                    "Every post kind except short videos, which are their own series; drafts and scheduled posts "
                            + "count on the day they were composed.");
            case MESSAGES_SENT -> List.of(volume,
                    "Messages people sent; system messages excluded. The count is all that leaves messaging.");
            case MODERATION_DECISIONS -> List.of(volume,
                    "Every decision taken that day, including ones later reversed: the moderation workload.");
            case FOLLOWS_CREATED -> List.of(volume,
                    "Accepted follows begun that day, including ones since unfollowed (recorded per day since "
                            + "V1048). A follow request counts on the day it was sent, once accepted.");
            case FRIENDSHIPS_CREATED -> List.of(volume,
                    "Friendships that still exist: one made and ended within the same few days is not counted.");
            case COMMENTS_CREATED, SHORT_VIDEOS_CREATED, REPORTS_FILED -> List.of(volume);
            case POSTS_PER_DAU, COMMENTS_PER_DAU, MESSAGES_PER_DAU -> List.of(perDau);
            case DAU_MAU_RATIO -> List.of(shared,
                    "DAU divided by MAU for the day, 0 to 1: how much of the month's audience was active that day. "
                            + "Refused on days whose DAU is under " + MetricKey.MINIMUM_BUCKET_SIZE + ".");
            case ACTIVATION_RATE -> List.of(shared,
                    "Each date is a registration cohort: the share of accounts whose registration_completed fell on "
                            + "it that, within 7 days, completed onboarding, made at least 3 connections (follows or "
                            + "accepted friend requests) and posted or commented. A date appears once its 7-day "
                            + "window has closed, so the last 8 days are absent.",
                    "A lower bound: only registration is strictly necessary, so an account without analytics "
                            + "consent can never count as activated.");
            case FEED_CTR -> List.of(shared,
                    "post_opened from the feed per post_impression. post_opened carries no feed kind, so this is "
                            + "not split by feed.");
            case TIME_SPENT_MINUTES_PER_ACTOR -> List.of(shared,
                    "Context, never a goal (PRD 8.3): read it beside hide, report and block rate, never alone.",
                    "Valid non-negative integer session_ended.durationMs events are summed (up to 12 hours "
                            + "per event) and divided by distinct reporting accounts, not all active accounts.",
                    "Current consented web instrumentation measures focused, visible document intervals only. "
                            + "Coverage is incomplete; overlapping tabs and devices are not deduplicated. "
                            + "No valid sample or a sample below the minimum is withheld, not shown as universal time spent.");
            case FEED_COMPOSITION_FOLLOWED_SHARE, FEED_COMPOSITION_FOLLOW_SHARE, FEED_COMPOSITION_FRIEND_SHARE,
                 FEED_COMPOSITION_COMMUNITY_SHARE, FEED_COMPOSITION_PAGE_SHARE,
                 FEED_COMPOSITION_RECOMMENDATION_SHARE -> List.of(shared,
                    "Share (0 to 1) of the feed items clients reported as served that day, by the source in "
                            + "feed_impression.sources[]. The followed share is FOLLOW + FRIEND and is the metric "
                            + "behind the 70% floor (PRD 8.1). RECOMMENDED and RECOMMENDATION are one source.",
                    "sampleSize is the accounts that reported any impression that day; a day with no impressions "
                            + "has no point.");
            case WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER -> List.of(shared,
                    "Context, never a goal (PRD 8.3): read it beside hide, report and block rate, never alone.",
                    "Per (session, video) the furthest watchedMs any video_* progress event reported, capped at "
                            + "10 minutes; autoplayed views count half. Divided by distinct viewers.");
            default -> List.of(shared);
        };
    }

    /**
     * @param source       the rollup table the points were read from
     * @param withheldDays cohort dates dropped under the minimum-bucket rule; always 0 for metric series, which refuse
     *                     instead
     */
    public record Series(String metric, String source, LocalDate from, LocalDate to, List<Point> points,
                         int withheldDays, List<String> caveats) {
    }

    /** @param sampleSize distinct actors (metrics) or cohort size (registrations, retention) behind the value */
    public record Point(LocalDate date, BigDecimal value, Integer sampleSize) {
    }
}
