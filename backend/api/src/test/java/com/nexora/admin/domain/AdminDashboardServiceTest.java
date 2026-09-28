package com.nexora.admin.domain;

import com.nexora.identity.api.AccountAdministration;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.lang.reflect.RecordComponent;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

/**
 * The dashboard says where each figure comes from, and no longer claims the rollup is unwritten.
 */
@DisplayName("admin dashboard")
class AdminDashboardServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");

    private final AccountAdministration accounts = Mockito.mock(AccountAdministration.class);
    private final AdminDashboardService service =
            new AdminDashboardService(accounts, Clock.fixed(NOW, ZoneOffset.UTC));

    @Test
    @DisplayName("flags every numeric figure with a source, and every one is LIVE today")
    void everyFigureHasASource() {
        when(accounts.totals(any())).thenReturn(new AccountAdministration.AccountTotals(
                10, Map.of(), 1, 2, 3, 4, 5, 6));

        AdminDashboardService.Overview overview = service.overview();

        Set<String> figures = Arrays.stream(AdminDashboardService.Overview.class.getRecordComponents())
                .map(RecordComponent::getName)
                .filter(name -> !List.of("computedAt", "caveats", "metricSources").contains(name))
                .collect(Collectors.toSet());
        assertThat(overview.metricSources().keySet()).containsExactlyInAnyOrderElementsOf(figures);
        assertThat(overview.metricSources().values()).containsOnly(AdminDashboardService.MetricSource.LIVE);
    }

    @Test
    @DisplayName("no longer says that nothing writes analytics_daily_metric")
    void caveatIsCorrect() {
        when(accounts.totals(any())).thenReturn(new AccountAdministration.AccountTotals(
                0, Map.of(), 0, 0, 0, 0, 0, 0));

        List<String> caveats = service.overview().caveats();

        assertThat(caveats).noneMatch(caveat -> caveat.contains("no rollup worker"));
        assertThat(caveats).anyMatch(caveat -> caveat.contains("DailyMetricsWorker"));
    }
}
