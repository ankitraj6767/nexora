package com.nexora.creators.domain;

import com.nexora.creators.api.CreatorEngagementSeries;
import com.nexora.creators.api.CreatorEngagementSeries.Point;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Day bucketing for the engagement chart: dense, ordered, windowed, and totals that match the days. */
@DisplayName("engagement series bucketing")
class EngagementSeriesAssemblerTest {

    private static final LocalDate D1 = LocalDate.of(2026, 9, 16);
    private static final LocalDate D2 = LocalDate.of(2026, 9, 17);
    private static final LocalDate D3 = LocalDate.of(2026, 9, 18);

    @Test
    @DisplayName("one point per day, oldest first, zero-filled where a source had nothing")
    void denseAndOrdered() {
        CreatorEngagementSeries series = EngagementSeriesAssembler.assemble(D1, D3, 12, false,
                Map.of(D1, 4L, D3, 1L),
                Map.of(D2, 2L),
                Map.of(),
                Map.of(D1, 90L, D2, 40L, D3, 7L));

        assertThat(series.from()).isEqualTo(D1);
        assertThat(series.to()).isEqualTo(D3);
        assertThat(series.postsCovered()).isEqualTo(12);
        assertThat(series.postsTruncated()).isFalse();
        assertThat(series.days()).containsExactly(
                new Point(D1, 4, 0, 0, 90),
                new Point(D2, 0, 2, 0, 40),
                new Point(D3, 1, 0, 0, 7));
    }

    @Test
    @DisplayName("totals are the sums of the days, and carry no date")
    void totals() {
        CreatorEngagementSeries series = EngagementSeriesAssembler.assemble(D1, D3, 3, true,
                Map.of(D1, 1L, D2, 2L, D3, 3L),
                Map.of(D1, 10L, D3, 5L),
                Map.of(D2, 4L),
                Map.of(D3, 100L));

        assertThat(series.totals()).isEqualTo(new Point(null, 6, 15, 4, 100));
        assertThat(series.postsTruncated()).isTrue();
    }

    @Test
    @DisplayName("a day outside the window is ignored rather than widening the chart")
    void outsideWindowIgnored() {
        CreatorEngagementSeries series = EngagementSeriesAssembler.assemble(D2, D3, 1, false,
                Map.of(D1, 50L, D2, 1L),
                Map.of(D3.plusDays(1), 9L),
                Map.of(),
                Map.of());

        assertThat(series.days()).hasSize(2);
        assertThat(series.totals()).isEqualTo(new Point(null, 1, 0, 0, 0));
    }

    @Test
    @DisplayName("a one-day window, null sources and negative counts all read as zero-safe")
    void edges() {
        CreatorEngagementSeries series = EngagementSeriesAssembler.assemble(D3, D3, 0, false,
                null, Map.of(D3, -3L), null, null);

        assertThat(series.days()).containsExactly(new Point(D3, 0, 0, 0, 0));
        assertThatThrownBy(() -> EngagementSeriesAssembler.assemble(D3, D1, 0, false,
                Map.of(), Map.of(), Map.of(), Map.of()))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
