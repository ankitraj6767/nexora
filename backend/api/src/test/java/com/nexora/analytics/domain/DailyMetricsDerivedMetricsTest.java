package com.nexora.analytics.domain;

import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("analytics rollup: activation, feed CTR and time spent")
class DailyMetricsDerivedMetricsTest {

    private static final Instant NOW = Instant.parse("2026-04-20T06:00:00Z");
    private static final LocalDate TODAY = LocalDate.of(2026, 4, 20);

    private final AnalyticsMetricStore store = Mockito.mock(AnalyticsMetricStore.class);

    @SuppressWarnings("unchecked")
    private final DailyMetricsWorker worker = new DailyMetricsWorker(store, Clock.fixed(NOW, ZoneOffset.UTC),
            Mockito.mock(ObjectProvider.class));

    @Test
    @DisplayName("activation is written only for cohorts whose 7-day window has closed, keyed on the cohort date")
    void activationWindow() {
        when(store.activationFunnel(any())).thenReturn(new AnalyticsMetricStore.ActivationFunnel(0, 0, 0, 0));
        LocalDate newestClosed = TODAY.minusDays(8);
        when(store.activationFunnel(newestClosed))
                .thenReturn(new AnalyticsMetricStore.ActivationFunnel(40, 30, 20, 10));

        int written = worker.rollUpActivation(TODAY);

        assertThat(written).isEqualTo(1);
        verify(store, never()).activationFunnel(TODAY.minusDays(7));
        verify(store).writeMetric(newestClosed, MetricKey.ACTIVATION_RATE, "all", new BigDecimal("0.2500"), 40);
        verify(store).writeMetric(newestClosed, MetricKey.ACTIVATION_RATE, "step_onboarded",
                new BigDecimal("0.7500"), 40);
        verify(store).writeMetric(newestClosed, MetricKey.ACTIVATION_RATE, "step_connected",
                new BigDecimal("0.5000"), 40);
    }

    @Test
    @DisplayName("feed CTR and minutes per actor are written each day with an actor sample size")
    void dailyDerived() {
        when(store.feedClickThrough(any(), any())).thenReturn(new AnalyticsMetricStore.FeedClickThrough(200, 30, 50));
        when(store.sessionTime(any(), any()))
                .thenReturn(new AnalyticsMetricStore.SessionTime(90 * 60_000L, 12, 30, 1));
        when(store.countByProperty(any(), any(), any(), any())).thenReturn(java.util.List.of());

        worker.rollUp();

        verify(store).writeMetric(TODAY, MetricKey.FEED_CTR, "all", new BigDecimal("0.1500"), 50);
        verify(store).writeMetric(TODAY, MetricKey.TIME_SPENT_MINUTES_PER_ACTOR, "all", new BigDecimal("3.0000"), 30);
    }

    @Test
    @DisplayName("time spent is context, so every read surface serves it with the counter-metrics beside it")
    void timeSpentIsContext() {
        assertThat(MetricKey.TIME_SPENT_MINUTES_PER_ACTOR.kind()).isEqualTo(MetricKey.Kind.CONTEXT);
        assertThat(MetricKey.TIME_SPENT_MINUTES_PER_ACTOR.isCounterMetric()).isFalse();
        assertThat(MetricKey.counterMetrics()).doesNotContain(MetricKey.TIME_SPENT_MINUTES_PER_ACTOR);
        assertThat(DailyMetricsWorker.ACTIVATION_LAG_DAYS).isEqualTo(8);
        verify(store, never()).writeMetric(any(), eq(MetricKey.DAU), any(), any(), anyInt());
    }
}
