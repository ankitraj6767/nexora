package com.nexora.analytics.domain;

import com.nexora.analytics.api.AccountStateSnapshots;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.infrastructure.AccountStateSnapshotStore;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.platform.metrics.DailyVolumeSource;
import com.nexora.platform.metrics.DailyVolumeSource.Measure;
import com.nexora.platform.security.NexoraPrincipal;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("analytics rollup: daily volumes, per-DAU ratios and the account-state snapshot")
class DailyVolumeMetricsTest {

    private static final Instant NOW = Instant.parse("2026-04-20T06:00:00Z");
    private static final LocalDate DAY = LocalDate.of(2026, 4, 19);
    private static final Instant FROM = DAY.atStartOfDay(ZoneOffset.UTC).toInstant();
    private static final Instant TO = DAY.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();

    private final AnalyticsMetricStore store = Mockito.mock(AnalyticsMetricStore.class);
    private final AccountAdministration accounts = Mockito.mock(AccountAdministration.class);
    private final AccountStateSnapshotStore snapshots = Mockito.mock(AccountStateSnapshotStore.class);

    /** A source answering fixed counts for the measures it owns. */
    private static DailyVolumeSource source(Map<Measure, Long> counts) {
        return new DailyVolumeSource() {
            @Override
            public Set<Measure> measures() {
                return counts.keySet();
            }

            @Override
            public long count(Measure measure, Instant from, Instant to) {
                assertThat(from).isEqualTo(FROM);
                assertThat(to).isEqualTo(TO);
                return counts.get(measure);
            }
        };
    }

    @SuppressWarnings("unchecked")
    private DailyMetricsWorker worker(List<DailyVolumeSource> sources) {
        return new DailyMetricsWorker(store, Clock.fixed(NOW, ZoneOffset.UTC), Mockito.mock(ObjectProvider.class),
                sources, accounts, snapshots);
    }

    @Test
    @DisplayName("each volume is written as a raw count with no sample size, so the bucket rule never refuses it")
    void volumesAreRawCounts() {
        DailyMetricsWorker worker = worker(List.of(
                source(Map.of(Measure.POSTS, 120L)),
                source(Map.of(Measure.MESSAGES, 900L, Measure.COMMENTS, 60L)),
                source(Map.of(Measure.REPORTS, 3L, Measure.MODERATION_DECISIONS, 2L)),
                source(Map.of(Measure.FOLLOWS, 40L, Measure.FRIENDSHIPS, 8L)),
                source(Map.of(Measure.SHORT_VIDEOS, 5L))));

        Map<Measure, Long> written = worker.writeVolumes(DAY, FROM, TO, 30);

        assertThat(written).hasSize(Measure.values().length);
        verify(store).writeMetric(DAY, MetricKey.POSTS_CREATED, "all", BigDecimal.valueOf(120), null);
        verify(store).writeMetric(DAY, MetricKey.MESSAGES_SENT, "all", BigDecimal.valueOf(900), null);
        verify(store).writeMetric(DAY, MetricKey.COMMENTS_CREATED, "all", BigDecimal.valueOf(60), null);
        verify(store).writeMetric(DAY, MetricKey.SHORT_VIDEOS_CREATED, "all", BigDecimal.valueOf(5), null);
        verify(store).writeMetric(DAY, MetricKey.REPORTS_FILED, "all", BigDecimal.valueOf(3), null);
        verify(store).writeMetric(DAY, MetricKey.MODERATION_DECISIONS, "all", BigDecimal.valueOf(2), null);
        verify(store).writeMetric(DAY, MetricKey.FOLLOWS_CREATED, "all", BigDecimal.valueOf(40), null);
        verify(store).writeMetric(DAY, MetricKey.FRIENDSHIPS_CREATED, "all", BigDecimal.valueOf(8), null);
    }

    @Test
    @DisplayName("per-DAU ratios divide by DAU and carry DAU as the sample size, so a quiet day is refused")
    void perDauRatios() {
        DailyMetricsWorker worker = worker(List.of(
                source(Map.of(Measure.POSTS, 120L, Measure.COMMENTS, 45L, Measure.MESSAGES, 1000L))));

        worker.writeVolumes(DAY, FROM, TO, 40);

        verify(store).writeMetric(DAY, MetricKey.POSTS_PER_DAU, "all", new BigDecimal("3.0000"), 40);
        verify(store).writeMetric(DAY, MetricKey.COMMENTS_PER_DAU, "all", new BigDecimal("1.1250"), 40);
        verify(store).writeMetric(DAY, MetricKey.MESSAGES_PER_DAU, "all", new BigDecimal("25.0000"), 40);
    }

    @Test
    @DisplayName("the ratio is zero, not a division error, on a day with no active accounts")
    void ratioArithmetic() {
        assertThat(DailyMetricsWorker.perActor(7, 0)).isEqualByComparingTo("0");
        assertThat(DailyMetricsWorker.perActor(10, 3)).isEqualTo(new BigDecimal("3.3333"));
        assertThat(DailyMetricsWorker.perActor(0, 50)).isEqualByComparingTo("0");
    }

    @Test
    @DisplayName("a measure with no source, or whose source fails, is not written at all — a gap, never a zero")
    void missingOrFailedSourceWritesNothing() {
        DailyVolumeSource failing = new DailyVolumeSource() {
            @Override
            public Set<Measure> measures() {
                return Set.of(Measure.MESSAGES);
            }

            @Override
            public long count(Measure measure, Instant from, Instant to) {
                throw new IllegalStateException("partition unavailable");
            }
        };
        DailyMetricsWorker worker = worker(List.of(source(Map.of(Measure.POSTS, 12L)), failing));

        Map<Measure, Long> written = worker.writeVolumes(DAY, FROM, TO, 30);

        assertThat(written).containsOnlyKeys(Measure.POSTS);
        verify(store, never()).writeMetric(any(), eq(MetricKey.MESSAGES_SENT), any(), any(), any());
        verify(store, never()).writeMetric(any(), eq(MetricKey.MESSAGES_PER_DAU), any(), any(), anyInt());
        verify(store, never()).writeMetric(any(), eq(MetricKey.COMMENTS_CREATED), any(), any(), any());
    }

    @Test
    @DisplayName("two sources claiming one measure: the first is kept, never summed")
    void duplicateSource() {
        DailyMetricsWorker worker = worker(List.of(
                source(Map.of(Measure.POSTS, 10L)), source(Map.of(Measure.POSTS, 99L))));
        assertThat(worker.writeVolumes(DAY, FROM, TO, 30)).containsEntry(Measure.POSTS, 10L);
        verify(store).writeMetric(DAY, MetricKey.POSTS_CREATED, "all", BigDecimal.valueOf(10), null);
    }

    @Test
    @DisplayName("every measure has a metric, and every volume metric is a VOLUME kind")
    void everyMeasureIsMapped() {
        assertThat(DailyMetricsWorker.VOLUME_METRICS.keySet()).isEqualTo(EnumSet.allOf(Measure.class));
        assertThat(DailyMetricsWorker.VOLUME_METRICS.values())
                .allSatisfy(metric -> assertThat(metric.kind()).isEqualTo(MetricKey.Kind.VOLUME));
        assertThat(Arrays.stream(MetricKey.values()).filter(m -> m.kind() == MetricKey.Kind.VOLUME))
                .containsExactlyInAnyOrderElementsOf(DailyMetricsWorker.VOLUME_METRICS.values());
        assertThat(MetricKey.counterMetrics()).doesNotContainAnyElementsOf(DailyMetricsWorker.VOLUME_METRICS.values());
    }

    @Test
    @DisplayName("the rollup pass writes DAU/MAU with DAU as its sample size")
    void dauMauRatio() {
        when(store.distinctActors(any(), any())).thenReturn(50, 200, 200);
        when(store.feedClickThrough(any(), any())).thenReturn(new AnalyticsMetricStore.FeedClickThrough(0, 0, 0));
        when(store.sessionTime(any(), any())).thenReturn(new AnalyticsMetricStore.SessionTime(0, 0, 0, 0));
        when(store.countByProperty(any(), any(), any(), any())).thenReturn(List.of());
        when(store.feedComposition(any(), any())).thenReturn(List.of());
        when(store.videoWatch(any(), any())).thenReturn(java.util.Optional.empty());

        worker(List.of()).rollUp();

        LocalDate today = LocalDate.of(2026, 4, 20);
        verify(store).writeMetric(today, MetricKey.DAU_MAU_RATIO, "all", new BigDecimal("0.2500"), 50);
    }

    @Test
    @DisplayName("the account-state snapshot is today's totals, taken at the pass's instant")
    void accountStateSnapshot() {
        when(accounts.totals(NOW)).thenReturn(new AccountAdministration.AccountTotals(
                1000, Map.of(NexoraPrincipal.AccountState.ACTIVE, 990L, NexoraPrincipal.AccountState.BANNED, 10L),
                5, 30, 400, 600, 800, 4));

        assertThat(worker(List.of()).snapshotAccountState()).isTrue();

        ArgumentCaptor<AccountStateSnapshots.Snapshot> written =
                ArgumentCaptor.forClass(AccountStateSnapshots.Snapshot.class);
        verify(snapshots).upsert(written.capture());
        AccountStateSnapshots.Snapshot snapshot = written.getValue();
        assertThat(snapshot.snapshotDate()).isEqualTo(LocalDate.of(2026, 4, 20));
        assertThat(snapshot.computedAt()).isEqualTo(NOW);
        assertThat(snapshot.totalAccounts()).isEqualTo(1000);
        assertThat(snapshot.accountsByState()).containsEntry(NexoraPrincipal.AccountState.BANNED, 10L);
        assertThat(snapshot.activeLast24h()).isEqualTo(400);
        assertThat(snapshot.staffAccounts()).isEqualTo(4);
    }

    @Test
    @DisplayName("a failed snapshot is contained, and the event-only worker takes none")
    void snapshotFailureIsContained() {
        when(accounts.totals(any())).thenThrow(new IllegalStateException("identity unavailable"));
        assertThat(worker(List.of()).snapshotAccountState()).isFalse();
        verify(snapshots, never()).upsert(any());

        @SuppressWarnings("unchecked")
        DailyMetricsWorker eventsOnly = new DailyMetricsWorker(store, Clock.fixed(NOW, ZoneOffset.UTC),
                Mockito.mock(ObjectProvider.class));
        assertThat(eventsOnly.snapshotAccountState()).isFalse();
        verify(store, never()).writeMetric(any(), eq(MetricKey.POSTS_CREATED), any(), any(), isNull());
    }
}
