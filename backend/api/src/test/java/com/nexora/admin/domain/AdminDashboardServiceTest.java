package com.nexora.admin.domain;

import com.nexora.analytics.api.AccountStateSnapshots;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.platform.security.NexoraPrincipal;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.lang.reflect.RecordComponent;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The dashboard reads the account-state rollup while it is fresh, computes live otherwise, and says which it did.
 */
@DisplayName("admin dashboard")
class AdminDashboardServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");

    private final AccountAdministration accounts = Mockito.mock(AccountAdministration.class);
    private final AccountStateSnapshots snapshots = Mockito.mock(AccountStateSnapshots.class);
    private final AdminDashboardService service =
            new AdminDashboardService(accounts, snapshots, Clock.fixed(NOW, ZoneOffset.UTC));

    private static AccountStateSnapshots.Snapshot snapshotAt(Instant computedAt) {
        return new AccountStateSnapshots.Snapshot(LocalDate.ofInstant(computedAt, ZoneOffset.UTC), computedAt,
                100, Map.of(NexoraPrincipal.AccountState.ACTIVE, 90L, NexoraPrincipal.AccountState.SUSPENDED, 10L),
                7, 21, 40, 60, 80, 3);
    }

    private void live() {
        when(accounts.totals(any())).thenReturn(new AccountAdministration.AccountTotals(
                10, Map.of(), 1, 2, 3, 4, 5, 6));
    }

    @Test
    @DisplayName("flags every numeric figure with a source")
    void everyFigureHasASource() {
        when(snapshots.latest()).thenReturn(Optional.empty());
        live();

        AdminDashboardService.Overview overview = service.overview();

        Set<String> figures = Arrays.stream(AdminDashboardService.Overview.class.getRecordComponents())
                .map(RecordComponent::getName)
                .filter(name -> !List.of("computedAt", "caveats", "metricSources").contains(name))
                .collect(Collectors.toSet());
        assertThat(overview.metricSources().keySet()).containsExactlyInAnyOrderElementsOf(figures);
    }

    @Nested
    @DisplayName("rollup freshness selection")
    class Freshness {

        @Test
        @DisplayName("no snapshot yet: LIVE")
        void noSnapshot() {
            assertThat(AdminDashboardService.select(Optional.empty(), NOW))
                    .isEqualTo(AdminDashboardService.Choice.LIVE_NO_ROLLUP);
        }

        @Test
        @DisplayName("a snapshot within the freshness window, inclusive: ROLLUP")
        void fresh() {
            assertThat(AdminDashboardService.select(Optional.of(snapshotAt(NOW.minus(Duration.ofMinutes(5)))), NOW))
                    .isEqualTo(AdminDashboardService.Choice.ROLLUP);
            assertThat(AdminDashboardService.select(
                    Optional.of(snapshotAt(NOW.minus(AdminDashboardService.FRESHNESS))), NOW))
                    .isEqualTo(AdminDashboardService.Choice.ROLLUP);
        }

        @Test
        @DisplayName("a snapshot older than the window: LIVE, because a stale 24-hour count is a different number")
        void stale() {
            assertThat(AdminDashboardService.select(Optional.of(snapshotAt(
                    NOW.minus(AdminDashboardService.FRESHNESS).minusSeconds(1))), NOW))
                    .isEqualTo(AdminDashboardService.Choice.LIVE_STALE_ROLLUP);
        }

        @Test
        @DisplayName("a snapshot slightly in the future (clock skew) is the newest there is: ROLLUP")
        void future() {
            assertThat(AdminDashboardService.select(Optional.of(snapshotAt(NOW.plusSeconds(30))), NOW))
                    .isEqualTo(AdminDashboardService.Choice.ROLLUP);
        }

        @Test
        @DisplayName("the freshness window is two hourly rollup passes")
        void windowIsTwoPasses() {
            assertThat(AdminDashboardService.FRESHNESS).isEqualTo(Duration.ofHours(2));
        }
    }

    @Nested
    @DisplayName("the overview")
    class OverviewSource {

        @Test
        @DisplayName("serves a fresh snapshot, labels every figure ROLLUP, and never queries identity")
        void servesTheRollup() {
            Instant taken = NOW.minus(Duration.ofMinutes(20));
            when(snapshots.latest()).thenReturn(Optional.of(snapshotAt(taken)));

            AdminDashboardService.Overview overview = service.overview();

            assertThat(overview.computedAt()).isEqualTo(taken);
            assertThat(overview.totalAccounts()).isEqualTo(100);
            assertThat(overview.registeredLast24h()).isEqualTo(7);
            assertThat(overview.activeLast30d()).isEqualTo(80);
            assertThat(overview.accountsByState()).containsEntry(NexoraPrincipal.AccountState.SUSPENDED, 10L);
            assertThat(overview.metricSources().values()).containsOnly(AdminDashboardService.MetricSource.ROLLUP);
            assertThat(overview.caveats()).anyMatch(c -> c.contains("analytics_account_state_daily"));
            verify(accounts, never()).totals(any());
        }

        @Test
        @DisplayName("with no snapshot, computes live and says the rollup has none yet")
        void fallsBackWhenMissing() {
            when(snapshots.latest()).thenReturn(Optional.empty());
            live();

            AdminDashboardService.Overview overview = service.overview();

            assertThat(overview.computedAt()).isEqualTo(NOW);
            assertThat(overview.totalAccounts()).isEqualTo(10);
            assertThat(overview.metricSources().values()).containsOnly(AdminDashboardService.MetricSource.LIVE);
            assertThat(overview.caveats()).anyMatch(c -> c.contains("no snapshot yet"));
            assertThat(overview.caveats()).anyMatch(c -> c.contains("DailyMetricsWorker"));
        }

        @Test
        @DisplayName("with a stale snapshot, computes live and names the snapshot's age")
        void fallsBackWhenStale() {
            Instant taken = NOW.minus(Duration.ofHours(5));
            when(snapshots.latest()).thenReturn(Optional.of(snapshotAt(taken)));
            live();

            AdminDashboardService.Overview overview = service.overview();

            assertThat(overview.totalAccounts()).isEqualTo(10);
            assertThat(overview.metricSources().values()).containsOnly(AdminDashboardService.MetricSource.LIVE);
            assertThat(overview.caveats()).anyMatch(c -> c.contains(taken.toString()) && c.contains("behind"));
        }

        @Test
        @DisplayName("an unreadable rollup falls back to live instead of failing the dashboard")
        void unreadableRollup() {
            when(snapshots.latest()).thenThrow(new IllegalStateException("relation does not exist"));
            live();

            assertThat(service.overview().metricSources().values())
                    .containsOnly(AdminDashboardService.MetricSource.LIVE);
        }

        @Test
        @DisplayName("no caveat claims content or messaging volumes are unmeasured")
        void caveatsAreCurrent() {
            when(snapshots.latest()).thenReturn(Optional.empty());
            live();
            List<String> caveats = service.overview().caveats();
            assertThat(caveats).noneMatch(caveat -> caveat.contains("no rollup worker"));
            assertThat(caveats).noneMatch(caveat -> caveat.contains("are not on this overview"));
            assertThat(caveats).anyMatch(caveat -> caveat.contains("messages"));
        }
    }
}
