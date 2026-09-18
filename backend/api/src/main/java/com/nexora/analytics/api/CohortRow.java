package com.nexora.analytics.api;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;

/**
 * One cell of the retention grid: how many of a day's new accounts were still active N days later.
 *
 * <p>Moved out of {@code AnalyticsMetricStore} for the reason given on {@link MetricPoint} — it is a response
 * shape, and a controller should not have to name an infrastructure class to declare what it returns.
 *
 * @param dayOffset how many days after {@code cohortDate} the retention was measured. 1, 7 and 30 are the
 *                  ones the product metrics in the brief ask for
 * @param retained  how many of {@code cohortSize} were active on that day
 */
public record CohortRow(LocalDate cohortDate, int dayOffset, int cohortSize, int retained) {

    /**
     * Retained as a fraction of the cohort.
     *
     * <p>Computed rather than stored, so it cannot disagree with its own numerator and denominator — which is
     * exactly what happens when a rate is persisted alongside the counts it came from and one of the three is
     * later recomputed.
     *
     * <p>Returns a scaled zero rather than throwing on an empty cohort. A day with no signups is an ordinary
     * fact about a new platform or a quiet holiday, and it must not take the retention screen down.
     */
    public BigDecimal retentionRate() {
        if (cohortSize == 0) {
            return BigDecimal.ZERO.setScale(4, RoundingMode.HALF_UP);
        }
        return BigDecimal.valueOf(retained)
                .divide(BigDecimal.valueOf(cohortSize), 4, RoundingMode.HALF_UP);
    }
}
