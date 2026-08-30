package com.nexora.analytics.domain;

import com.nexora.analytics.api.MetricKey;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Relationships between constants that are individually reasonable and jointly load-bearing.
 *
 * <p>Each assertion here guards a pairing that is invisible at either declaration site. The constants live
 * in different classes for good reasons, which is exactly why nothing would notice one of them moving.
 */
class AnalyticsInvariantTest {

    @Test
    @DisplayName("the rollup recompute window exceeds the accepted backdate")
    void noAcceptedEventCanMissTheRollup() {
        // The failure this prevents: an event accepted with occurredAt 47 hours ago, when the rollup only
        // recomputes 2 days, lands in a day whose totals were finalised before it arrived. It is stored,
        // it is correct, and it is never counted — a silent undercount that grows with offline usage and
        // would only ever be noticed by someone reconciling raw events against the daily table by hand.
        Duration recomputeWindow = Duration.ofDays(DailyMetricsWorker.RECOMPUTE_DAYS);

        assertThat(recomputeWindow)
                .as("DailyMetricsWorker.RECOMPUTE_DAYS (%d days) must exceed "
                                + "EventIngestService.MAX_BACKDATE (%d hours), or accepted events can "
                                + "land in a day that is never recomputed",
                        DailyMetricsWorker.RECOMPUTE_DAYS, EventIngestService.MAX_BACKDATE.toHours())
                .isGreaterThan(EventIngestService.MAX_BACKDATE);
    }

    @Test
    @DisplayName("the accepted backdate exceeds the client's own offline queue window")
    void clientQueueFitsInsideTheAcceptedWindow() {
        // EVENT_SCHEMA.md §5: the client persists offline events for up to 24 hours. If the server accepted
        // less than that, a client draining a full queue after a day offline would have its oldest events
        // refused — data the client took care to keep, discarded on arrival.
        assertThat(EventIngestService.MAX_BACKDATE)
                .as("the server must accept everything a compliant client can still be holding")
                .isGreaterThanOrEqualTo(Duration.ofHours(24));
    }

    @Test
    @DisplayName("clock skew tolerance is small enough not to cross a rollup boundary carelessly")
    void clockSkewIsBounded() {
        assertThat(EventIngestService.MAX_CLOCK_SKEW)
                .isLessThanOrEqualTo(Duration.ofHours(2))
                .isGreaterThan(Duration.ZERO);
    }

    @Test
    @DisplayName("every primary metric has at least one counter-metric to contradict it")
    void counterMetricsExist() {
        // PRD.md §8.3 requires that a dashboard cannot show a primary metric without its counter-metric,
        // and AnalyticsController enforces it by attaching all of them. That enforcement is vacuous if the
        // counter-metric set is ever empty, which is the state this guards.
        assertThat(MetricKey.counterMetrics())
                .as("AnalyticsController attaches these to every primary metric response; "
                        + "an empty set would make the coupling silently decorative")
                .isNotEmpty();

        assertThat(MetricKey.counterMetrics())
                .allSatisfy(metric -> assertThat(metric.isCounterMetric()).isTrue());
    }

    @Test
    @DisplayName("the minimum bucket size matches the schema comment")
    void minimumBucketSize() {
        // analytics_daily_metric's own comment says "Aggregates below a bucket size of 25 are refused, not
        // silently suppressed". Changing the constant without changing the schema comment would leave the
        // database describing a control that no longer matches the code.
        assertThat(MetricKey.MINIMUM_BUCKET_SIZE).isEqualTo(25);
    }

    @Test
    @DisplayName("metric keys are unique and fit the column")
    void metricKeysFitTheColumn() {
        assertThat(java.util.Arrays.stream(MetricKey.values()).map(MetricKey::key).distinct().count())
                .isEqualTo(MetricKey.values().length);

        for (MetricKey metric : MetricKey.values()) {
            assertThat(metric.key().length())
                    .as("%s must fit analytics_daily_metric.metric_key, which is varchar(64)", metric)
                    .isLessThanOrEqualTo(64);
            assertThat(MetricKey.fromKey(metric.key())).contains(metric);
        }
    }
}
