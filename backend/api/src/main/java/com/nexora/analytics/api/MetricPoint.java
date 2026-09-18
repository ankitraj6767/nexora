package com.nexora.analytics.api;

import java.math.BigDecimal;
import java.time.LocalDate;

/**
 * One point in a daily metric series.
 *
 * <h2>Why this is in {@code api} rather than nested in {@code AnalyticsMetricStore}</h2>
 * It is the shape {@code AnalyticsController} returns to a client, and while it lived on the store the
 * {@code web} layer had to name {@code analytics.infrastructure} to declare its own response type — the
 * violation {@code LayerArchTest.webDoesNotReachInfrastructure} exists to catch. The practical cost of that
 * arrangement is that the JSON a staff dashboard consumes could not be changed without editing a class whose
 * other job is mapping a {@code ResultSet}.
 *
 * @param dimension  the breakdown this point belongs to, or {@code "all"} for the undifferentiated total.
 *                   Never null: the store coalesces a blank dimension to {@code "all"} on write, so a client
 *                   can group on this field without a null branch
 * @param sampleSize how many distinct actors the value was computed over, or null when the metric is not
 *                   actor-scoped — a raw event count has no bucket to be too small. The distinction is
 *                   load-bearing rather than cosmetic: {@code MetricKey.MINIMUM_BUCKET_SIZE} suppresses
 *                   small actor-scoped buckets to stop an aggregate identifying an individual, and applying
 *                   that to a plain event total would refuse a figure that discloses nothing
 */
public record MetricPoint(LocalDate date, String dimension, BigDecimal value, Integer sampleSize) {
}
