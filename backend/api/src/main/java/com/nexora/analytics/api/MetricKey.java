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
    /**
     * Share of a day's registration cohort that activated within 7 days: {@code registration_completed} →
     * {@code onboarding_completed} → ≥ 3 connections → ≥ 1 {@code post_created | comment_created}
     * ({@code PRD.md} §8.1). Keyed on the <em>cohort</em> date, written once the 7-day window has closed.
     * Dimensions {@code step_onboarded} and {@code step_connected} carry the cumulative funnel steps as shares
     * of the same cohort; {@code all} is the full activation rate.
     */
    ACTIVATION_RATE("activation_rate", Kind.PRIMARY),
    /** {@code post_opened} with a feed origin ÷ {@code post_impression}. */
    FEED_CTR("feed_ctr", Kind.PRIMARY),
    /**
     * Minutes per actor with a {@code session_ended} that day: {@code Σ durationMs ÷ 60 000 ÷ actors}.
     *
     * <p>{@link Kind#CONTEXT}, not {@link Kind#PRIMARY}: {@code PRD.md} §8.3 — "time spent is reported as
     * context, never as a goal, and never alone".
     */
    TIME_SPENT_MINUTES_PER_ACTOR("time_spent_minutes_per_actor", Kind.CONTEXT),
    /**
     * Share of the day's served feed items by source, from {@code feed_impression.sources[]}.
     *
     * <p>Dimension {@code all} is the followed share — {@code FOLLOW + FRIEND} over every source — which is the
     * metric behind the ≥70% floor in {@code PRD.md} §8.1. Dimensions {@code follow}, {@code friend},
     * {@code community}, {@code page}, {@code recommendation} and {@code other} are each source's share, summing to
     * 1. {@code RECOMMENDED} (the timeline's name) and {@code RECOMMENDATION} are the same source. Every dimension's
     * {@code sample_size} is the distinct actors who reported an impression that day.
     */
    FEED_COMPOSITION_SHARE("feed_composition_share", Kind.PRIMARY),
    /**
     * Weighted video watch minutes per viewer, from {@code video_*} progress events.
     *
     * <p>The weighting, decided here because {@code EVENT_SCHEMA.md} §6 left it open: one view is one
     * (session, item); its watch time is the largest {@code watchedMs} any of its progress events reported, capped at
     * ten minutes (a looping clip left running is not ten hours of interest); a view whose {@code video_started} says
     * {@code autoplay = true} counts half, because the viewer did not choose it. Dimension {@code all} is weighted
     * minutes per viewer; {@code total_minutes} is the day's weighted total.
     *
     * <p>{@link Kind#CONTEXT}: it is time spent, so {@code PRD.md} §8.3 applies — context, never a goal, never alone.
     */
    WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER("weighted_video_watch_minutes_per_viewer", Kind.CONTEXT),

    /**
     * {@link #DAU} ÷ {@link #MAU} for the day, 0 to 1 — how much of the month's audience came back that day.
     * {@code sample_size} is the DAU, so a quiet day is refused under the minimum-bucket rule like DAU itself.
     */
    DAU_MAU_RATIO("dau_mau_ratio", Kind.PRIMARY),

    // ------------------------------------------------------------------ volume
    // Daily counts from the owning modules (platform DailyVolumeSource), not from analytics events: a count of
    // posts_post rows is complete whatever anybody's analytics consent, where post_created is consent-gated and
    // would under-count opt-in regions. Counts only — nothing about any item. sample_size is null (a raw count is
    // not actor-scoped; see MetricPoint), so the minimum-bucket rule does not refuse them.
    /** Posts created that day, every kind except {@code SHORT_VIDEO}. */
    POSTS_CREATED("posts_created", Kind.VOLUME),
    COMMENTS_CREATED("comments_created", Kind.VOLUME),
    SHORT_VIDEOS_CREATED("short_videos_created", Kind.VOLUME),
    /** Messages people sent that day; a count only, never content. */
    MESSAGES_SENT("messages_sent", Kind.VOLUME),
    REPORTS_FILED("reports_filed", Kind.VOLUME),
    /** Moderation decisions taken that day, including ones later reversed: the moderation workload. */
    MODERATION_DECISIONS("moderation_decisions", Kind.VOLUME),
    FOLLOWS_CREATED("follows_created", Kind.VOLUME),
    FRIENDSHIPS_CREATED("friendships_created", Kind.VOLUME),
    /**
     * Per-active-account ratios: a volume above ÷ {@link #DAU}. {@code sample_size} is the DAU, so these are
     * refused on any day with fewer than {@link #MINIMUM_BUCKET_SIZE} active accounts — a "per active account"
     * figure over a handful of people describes those people.
     */
    POSTS_PER_DAU("posts_per_dau", Kind.PRIMARY),
    COMMENTS_PER_DAU("comments_per_dau", Kind.PRIMARY),
    MESSAGES_PER_DAU("messages_per_dau", Kind.PRIMARY),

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
        COUNTER,
        /**
         * Reported for context and never as a target. Treated like a primary by every read surface — served only
         * with the counter-metrics beside it — so it cannot be charted alone either.
         */
        CONTEXT,
        /**
         * A raw daily count of activity (posts, messages, reports…), read for capacity and workload rather than as a
         * target. Served like a primary — with the counter-metrics beside it.
         */
        VOLUME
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
