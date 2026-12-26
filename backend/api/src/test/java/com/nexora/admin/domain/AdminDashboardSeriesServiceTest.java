package com.nexora.admin.domain;

import com.nexora.analytics.api.CohortRow;
import com.nexora.analytics.api.DailyMetrics;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.api.MetricPoint;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** {@code GET /admin/dashboard/series}: only what DailyMetricsWorker writes, under the analytics privacy rules. */
@DisplayName("admin dashboard series")
class AdminDashboardSeriesServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final LocalDate TODAY = LocalDate.of(2026, 9, 18);

    private final DailyMetrics metrics = Mockito.mock(DailyMetrics.class);
    private final AdminDashboardSeriesService service =
            new AdminDashboardSeriesService(metrics, Clock.fixed(NOW, ZoneOffset.UTC));

    private static NexoraPrincipal staff(String... permissions) {
        return new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(), Set.of(permissions),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd", "otp"), null, null, "en", "IN");
    }

    @Test
    @DisplayName("DAU reads the dau rollup for the window, aggregate dimension only")
    void dau() {
        when(metrics.series(MetricKey.DAU, TODAY.minusDays(6), TODAY)).thenReturn(List.of(
                new MetricPoint(TODAY.minusDays(1), "all", BigDecimal.valueOf(120), 120),
                new MetricPoint(TODAY, "all", BigDecimal.valueOf(80), 80)));

        AdminDashboardSeriesService.Series series =
                service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), "DAU", 7);

        assertThat(series.metric()).isEqualTo("dau");
        assertThat(series.source()).isEqualTo("analytics_daily_metric");
        assertThat(series.from()).isEqualTo(TODAY.minusDays(6));
        assertThat(series.points()).extracting(AdminDashboardSeriesService.Point::value)
                .containsExactly(BigDecimal.valueOf(120), BigDecimal.valueOf(80));
    }

    @Test
    @DisplayName("activation, feed CTR and time spent are served from the rollup, the funnel steps filtered out")
    void derivedProductMetrics() {
        when(metrics.series(MetricKey.ACTIVATION_RATE, TODAY.minusDays(29), TODAY)).thenReturn(List.of(
                new MetricPoint(TODAY.minusDays(8), "all", new BigDecimal("0.4100"), 60),
                new MetricPoint(TODAY.minusDays(8), "step_onboarded", new BigDecimal("0.8000"), 60)));

        AdminDashboardSeriesService.Series activation =
                service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), "activation_rate", null);

        assertThat(activation.points()).singleElement()
                .satisfies(p -> assertThat(p.value()).isEqualByComparingTo("0.41"));
        assertThat(activation.caveats()).anyMatch(c -> c.contains("lower bound"));

        when(metrics.series(MetricKey.TIME_SPENT_MINUTES_PER_ACTOR, TODAY.minusDays(29), TODAY))
                .thenReturn(List.of());
        var duration = service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), "time_spent_minutes_per_actor", null);
        assertThat(duration.points()).isEmpty();
        assertThat(duration.caveats()).anyMatch(c -> c.contains("never a goal"))
                .anyMatch(c -> c.contains("12 hours") && c.contains("distinct reporting accounts"))
                .anyMatch(c -> c.contains("focused, visible") && c.contains("not deduplicated")
                        && c.contains("withheld") && c.contains("not shown as universal time spent"))
                .noneMatch(c -> c.contains("Zero until"));

        when(metrics.series(MetricKey.FEED_CTR, TODAY.minusDays(29), TODAY)).thenReturn(List.of());
        assertThat(service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), "feed_ctr", null).source())
                .isEqualTo("analytics_daily_metric");
    }

    @Test
    @DisplayName("the minimum-bucket refusal of the analytics read propagates")
    void bucketRefusalPropagates() {
        when(metrics.series(any(), any(), any()))
                .thenThrow(new NexoraException(ErrorCode.AGGREGATE_MINIMUM_NOT_MET));
        assertThatThrownBy(() -> service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), "wau", 30))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.AGGREGATE_MINIMUM_NOT_MET));
    }

    @Test
    @DisplayName("new registrations are the D1 cohort sizes, with small cohorts withheld and counted")
    void registrations() {
        when(metrics.cohorts(TODAY.minusDays(29), TODAY)).thenReturn(List.of(
                new CohortRow(TODAY.minusDays(5), 1, 40, 20),
                new CohortRow(TODAY.minusDays(5), 7, 40, 10),
                new CohortRow(TODAY.minusDays(4), 1, 3, 1)));

        AdminDashboardSeriesService.Series series =
                service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), "new_registrations", null);

        assertThat(series.points()).singleElement().satisfies(point -> {
            assertThat(point.date()).isEqualTo(TODAY.minusDays(5));
            assertThat(point.value()).isEqualByComparingTo("40");
        });
        assertThat(series.withheldDays()).isEqualTo(1);
    }

    @Test
    @DisplayName("retention needs the cohort permission on top of the dashboard one")
    void retentionNeedsTheCohortPermission() {
        assertThatThrownBy(() -> service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), "retention_d7", 30))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));

        when(metrics.cohorts(any(), any())).thenReturn(List.of(new CohortRow(TODAY.minusDays(10), 7, 50, 10)));
        AdminDashboardSeriesService.Series series = service.series(
                staff(Permission.ANALYTICS_DASHBOARD_READ, Permission.ANALYTICS_COHORT_READ_AGGREGATE),
                "retention_d7", 30);
        assertThat(series.points()).singleElement()
                .satisfies(point -> assertThat(point.value()).isEqualByComparingTo("0.2"));
    }

    @Test
    @DisplayName("metrics the worker does not write are refused, not invented")
    void refusesWhatIsNotRolledUp() {
        for (String metric : List.of("posts", "comments", "messages", "reports")) {
            assertThatThrownBy(() -> service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), metric, 30))
                    .as(metric)
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        }
    }

    @Test
    @DisplayName("the window is clamped to the analytics read ceiling")
    void clamps() {
        when(metrics.series(any(), any(), any())).thenReturn(List.of());
        service.series(staff(Permission.ANALYTICS_DASHBOARD_READ), "mau", 10_000);
        verify(metrics).series(MetricKey.MAU, TODAY.minusDays(AdminDashboardSeriesService.MAX_DAYS - 1L), TODAY);
    }
}
