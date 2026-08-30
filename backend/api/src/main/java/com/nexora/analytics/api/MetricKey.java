package com.nexora.analytics.api;

import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;

/**
 * The metrics {@code DailyMetricsWorker} computes, and which of them are counter-metrics.
 *
 * <h2>Why counter-metrics are a property of the enum</h2>
 * {@code PRD.md} §8.3 requires that a dashboard cannot show a primary metric without its counter-metric,
 * and the table comment on {@code analytics_daily_metric} repeats it. A convention would not survive the
 * first dashboard somebody builds in a hurry. Declaring the pairing here means the read surface can refuse
 * to serve a primary metric without also serving what contradicts it, and {@link #counterMetrics()} is
 * what makes that check possible rather than aspirational.
 *
 * <p>The reason this matters is concrete: a ranking change that raises {@link #MEANINGFUL_INTERACTIONS}
 * by 8% while doubling {@link #HIDE_RATE_PER_1K} has made the product worse, and a dashboard showing only
 * the first would report it as a win.
 */
public enum MetricKey {

    // ------------------------------------------------------------------ audience
    /** Distinct actors with any strictly-necessary event on the day. */
    DAU("dau", Kind.PRIMARY),
    /** Distinct actors over the trailing 7 days. */
    WAU("wau", Kind.PRIMARY),
    /** Distinct actors over the trailing 30 days. */
    MAU("mau", Kind.PRIMARY),

    // ------------------------------------------------------------------ engagement
    /** {@code comment_created + message_sent + friend_request_accepted + community_post_created}. */
    MEANINGFUL_INTERACTIONS("meaningful_interactions", Kind.PRIMARY),
    MEANINGFUL_INTERACTIONS_PER_DAU("meaningful_interactions_per_dau", Kind.PRIMARY),
    POST_IMPRESSIONS("post_impressions", Kind.PRIMARY),
    /** {@code post_created ÷ composer_opened}. Measures whether people who start finish. */
    POST_SUCCESS_RATE("post_success_rate", Kind.PRIMARY),
    UPLOAD_SUCCESS_RATE("upload_success_rate", Kind.PRIMARY),
    NOTIFICATION_CTR("notification_ctr", Kind.PRIMARY),

    // ------------------------------------------------------------------ counter-metrics
    /**
     * {@code (post_hidden + post_not_interested) per 1 000 post_impression}.
     *
     * <p>The counter-metric to every engagement number above it.
     */
    HIDE_RATE_PER_1K("hide_rate_per_1k", Kind.COUNTER),
    REPORT_RATE_PER_1K("report_rate_per_1k", Kind.COUNTER),
    BLOCK_RATE_PER_100_DAU("block_rate_per_100_dau", Kind.COUNTER),
    NOTIFICATION_DISABLE_RATE_PER_1K("notification_disable_rate_per_1k", Kind.COUNTER);

    public enum Kind {
        PRIMARY,
        /** A metric whose rise means the product got worse. */
        COUNTER
    }

    /**
     * The minimum number of distinct actors behind an aggregate before it may be served.
     *
     * <p>25. Below this a "aggregate" is close enough to an individual that differencing across two
     * queries recovers one person's behaviour — ask for a segment of 26 and then for the 25 that exclude
     * somebody, and the difference is that person. {@code analytics_daily_metric.sample_size} exists to
     * carry this, and the read surface refuses rather than suppresses: a suppressed cell that returns zero
     * is indistinguishable from a real zero, and an analyst will treat it as one.
     */
    public static final int MINIMUM_BUCKET_SIZE = 25;

    private final String key;
    private final Kind kind;

    MetricKey(String key, Kind kind) {
        this.key = key;
        this.kind = kind;
    }

    /** The value stored in {@code analytics_daily_metric.metric_key}. */
    public String key() {
        return key;
    }

    public Kind kind() {
        return kind;
    }

    public boolean isCounterMetric() {
        return kind == Kind.COUNTER;
    }

    /** Every counter-metric, so a read surface can require them alongside a primary. */
    public static java.util.List<MetricKey> counterMetrics() {
        return Arrays.stream(values()).filter(MetricKey::isCounterMetric).toList();
    }

    public static Optional<MetricKey> fromKey(String key) {
        if (key == null || key.isBlank()) {
            return Optional.empty();
        }
        String needle = key.strip().toLowerCase(Locale.ROOT);
        return Arrays.stream(values()).filter(metric -> metric.key.equals(needle)).findFirst();
    }
}
