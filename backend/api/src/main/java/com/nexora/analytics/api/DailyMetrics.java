package com.nexora.analytics.api;

import java.time.LocalDate;
import java.util.List;

/**
 * Read access to what {@code DailyMetricsWorker} has rolled up, for modules outside {@code analytics}.
 *
 * <p>Nothing here computes anything: it serves {@code analytics_daily_metric} and {@code analytics_cohort} rows as they
 * were written, under the same minimum-bucket rule the analytics admin routes apply. A caller cannot ask for a metric
 * the worker does not write, because {@link MetricKey} is exactly that set.
 */
public interface DailyMetrics {

    /**
     * One metric's daily points, oldest first, for UTC days {@code [from, to]}. Days with no row are absent.
     *
     * @throws com.nexora.platform.error.NexoraException {@code AGGREGATE_MINIMUM_NOT_MET} when any day in the window
     *         has fewer than {@link MetricKey#MINIMUM_BUCKET_SIZE} distinct actors behind it — refused, not filtered,
     *         for the reason {@code MetricQueryService} gives
     */
    List<MetricPoint> series(MetricKey metric, LocalDate from, LocalDate to);

    /**
     * Retention cohorts whose cohort date is in {@code [from, to]}: one row per (cohort date, offset) for the D1, D7
     * and D30 offsets whose window has closed. Unfiltered — the caller applies the minimum cohort size.
     */
    List<CohortRow> cohorts(LocalDate from, LocalDate to);
}
