package com.nexora.analytics.domain;

import com.nexora.admin.domain.AdminDashboardSeriesService;
import com.nexora.analytics.api.DailyMetrics;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.api.MetricPoint;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("analytics: feed composition share and weighted video watch time")
class FeedCompositionAndVideoMetricsTest {

    private static final Instant NOW = Instant.parse("2026-04-20T06:00:00Z");
    private static final LocalDate TODAY = LocalDate.of(2026, 4, 20);
    private static final Instant FROM = TODAY.atStartOfDay(ZoneOffset.UTC).toInstant();
    private static final Instant TO = FROM.plusSeconds(86_400);

    private final AnalyticsMetricStore store = Mockito.mock(AnalyticsMetricStore.class);

    @SuppressWarnings("unchecked")
    private final DailyMetricsWorker worker = new DailyMetricsWorker(store, Clock.fixed(NOW, ZoneOffset.UTC),
            Mockito.mock(ObjectProvider.class));

    @Nested
    @DisplayName("the rollup")
    class Rollup {

        @Test
        @DisplayName("composition: followed share under all, each source's share, same actor sample everywhere")
        void composition() {
            when(store.feedComposition(FROM, TO)).thenReturn(List.of(
                    new AnalyticsMetricStore.SourceCount("FOLLOW", 500, 40),
                    new AnalyticsMetricStore.SourceCount("FRIEND", 200, 30),
                    new AnalyticsMetricStore.SourceCount("COMMUNITY", 100, 10),
                    new AnalyticsMetricStore.SourceCount("PAGE", 50, 5),
                    new AnalyticsMetricStore.SourceCount("RECOMMENDED", 100, 20),
                    new AnalyticsMetricStore.SourceCount("RECOMMENDATION", 25, 2),
                    new AnalyticsMetricStore.SourceCount("REPOST", 25, 2),
                    new AnalyticsMetricStore.SourceCount(null, 1_000, 60)));

            worker.writeFeedComposition(TODAY, FROM, TO);

            verify(store).writeMetric(TODAY, MetricKey.FEED_COMPOSITION_SHARE, "all", new BigDecimal("0.7000"), 60);
            verify(store).writeMetric(TODAY, MetricKey.FEED_COMPOSITION_SHARE, "follow", new BigDecimal("0.5000"), 60);
            verify(store).writeMetric(TODAY, MetricKey.FEED_COMPOSITION_SHARE, "friend", new BigDecimal("0.2000"), 60);
            verify(store).writeMetric(TODAY, MetricKey.FEED_COMPOSITION_SHARE, "community", new BigDecimal("0.1000"),
                    60);
            verify(store).writeMetric(TODAY, MetricKey.FEED_COMPOSITION_SHARE, "page", new BigDecimal("0.0500"), 60);
            verify(store).writeMetric(TODAY, MetricKey.FEED_COMPOSITION_SHARE, "recommendation",
                    new BigDecimal("0.1250"), 60);
            verify(store).writeMetric(TODAY, MetricKey.FEED_COMPOSITION_SHARE, "other", new BigDecimal("0.0250"), 60);
        }

        @Test
        @DisplayName("composition: a day with no impressions writes nothing rather than a zero followed share")
        void compositionEmpty() {
            when(store.feedComposition(FROM, TO)).thenReturn(List.of());
            worker.writeFeedComposition(TODAY, FROM, TO);
            verify(store, never()).writeMetric(any(), eq(MetricKey.FEED_COMPOSITION_SHARE), any(), any(), any());
        }

        @Test
        @DisplayName("video: weighted minutes per viewer, and the day's weighted total")
        void video() {
            when(store.videoWatch(FROM, TO)).thenReturn(Optional.of(
                    new AnalyticsMetricStore.VideoWatch(new BigDecimal("9000000"), 120, 50)));

            worker.writeVideoWatch(TODAY, FROM, TO);

            verify(store).writeMetric(TODAY, MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER, "all",
                    new BigDecimal("3.0000"), 50);
            verify(store).writeMetric(TODAY, MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER, "total_minutes",
                    new BigDecimal("150.0000"), 50);
        }

        @Test
        @DisplayName("the source names map onto the five dimensions, anything else is other")
        void sources() {
            assertThat(DailyMetricsWorker.compositionSource("recommended")).isEqualTo("recommendation");
            assertThat(DailyMetricsWorker.compositionSource(" Page ")).isEqualTo("page");
            assertThat(DailyMetricsWorker.compositionSource("REPOST")).isEqualTo("other");
            assertThat(DailyMetricsWorker.compositionSource(null)).isEqualTo("other");
        }

        @Test
        @DisplayName("watch time is context, never a primary; composition is a primary")
        void kinds() {
            assertThat(MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER.kind()).isEqualTo(MetricKey.Kind.CONTEXT);
            assertThat(MetricKey.FEED_COMPOSITION_SHARE.kind()).isEqualTo(MetricKey.Kind.PRIMARY);
            assertThat(MetricKey.counterMetrics()).doesNotContain(MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER,
                    MetricKey.FEED_COMPOSITION_SHARE);
        }
    }

    @Nested
    @DisplayName("the dashboard series")
    class Series {

        private final DailyMetrics metrics = Mockito.mock(DailyMetrics.class);
        private final AdminDashboardSeriesService service =
                new AdminDashboardSeriesService(metrics, Clock.fixed(NOW, ZoneOffset.UTC));
        private final NexoraPrincipal analyst = new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(),
                Set.of(Permission.ANALYTICS_DASHBOARD_READ), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T0, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd", "otp"), null,
                null, "en", "IN");

        @Test
        @DisplayName("each composition series charts its own dimension of the one rollup")
        void compositionDimensions() {
            when(metrics.series(MetricKey.FEED_COMPOSITION_SHARE, TODAY.minusDays(29), TODAY)).thenReturn(List.of(
                    new MetricPoint(TODAY, "all", new BigDecimal("0.7200"), 80),
                    new MetricPoint(TODAY, "page", new BigDecimal("0.0400"), 80),
                    new MetricPoint(TODAY, "recommendation", new BigDecimal("0.1100"), 80)));

            assertThat(service.series(analyst, "feed_composition_followed_share", null).points())
                    .singleElement().satisfies(p -> assertThat(p.value()).isEqualByComparingTo("0.72"));
            assertThat(service.series(analyst, "feed_composition_page_share", null).points())
                    .singleElement().satisfies(p -> assertThat(p.value()).isEqualByComparingTo("0.04"));
            AdminDashboardSeriesService.Series rec =
                    service.series(analyst, "feed_composition_recommendation_share", null);
            assertThat(rec.points()).singleElement()
                    .satisfies(p -> assertThat(p.value()).isEqualByComparingTo("0.11"));
            assertThat(rec.caveats()).anyMatch(c -> c.contains("70% floor"));
        }

        @Test
        @DisplayName("watch time is served with its context caveat and the weighting stated")
        void video() {
            when(metrics.series(MetricKey.WEIGHTED_VIDEO_WATCH_MINUTES_PER_VIEWER, TODAY.minusDays(29), TODAY))
                    .thenReturn(List.of(new MetricPoint(TODAY, "all", new BigDecimal("2.5000"), 40),
                            new MetricPoint(TODAY, "total_minutes", new BigDecimal("100.0000"), 40)));
            AdminDashboardSeriesService.Series series =
                    service.series(analyst, "weighted_video_watch_minutes_per_viewer", null);
            assertThat(series.points()).singleElement()
                    .satisfies(p -> assertThat(p.value()).isEqualByComparingTo("2.5"));
            assertThat(series.caveats()).anyMatch(c -> c.contains("never a goal"))
                    .anyMatch(c -> c.contains("autoplayed views count half"));
        }

        @Test
        @DisplayName("k-anonymity: a small-bucket day is refused, as for every rollup metric")
        void refusal() {
            when(metrics.series(any(), any(), any())).thenThrow(new NexoraException(
                    ErrorCode.AGGREGATE_MINIMUM_NOT_MET, "small"));
            assertThatThrownBy(() -> service.series(analyst, "feed_composition_followed_share", 7))
                    .isInstanceOf(NexoraException.class);
        }
    }
}
