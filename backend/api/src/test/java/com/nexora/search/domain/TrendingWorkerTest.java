package com.nexora.search.domain;

import com.nexora.posts.api.HashtagInsights;
import com.nexora.search.infrastructure.TrendingRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * What makes a tag trend, pinned. Trending had never been observed non-empty — a real trend needs 25 distinct
 * authors inside six hours — so this is the evidence that the list does fill when the data is there, and stays
 * honest when it is not.
 */
@DisplayName("search: trending computation")
class TrendingWorkerTest {

    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");

    private final HashtagInsights hashtags = Mockito.mock(HashtagInsights.class);
    private final TrendingRepository repository = Mockito.mock(TrendingRepository.class);
    private final TrendingWorker worker = new TrendingWorker(hashtags, repository,
            Mockito.mock(org.springframework.transaction.PlatformTransactionManager.class),
            Clock.fixed(NOW, ZoneOffset.UTC));

    private void usage(Map<String, Long> recent, Map<String, Long> baseline) {
        Instant recentFrom = NOW.minus(Duration.ofHours(6));
        when(hashtags.hashtagAuthorCounts(eq(recentFrom), eq(NOW), anyInt())).thenReturn(rows(recent));
        when(hashtags.hashtagAuthorCounts(eq(NOW.minus(Duration.ofHours(24))), eq(recentFrom), anyInt()))
                .thenReturn(rows(baseline));
    }

    private static List<HashtagInsights.Usage> rows(Map<String, Long> counts) {
        return counts.entrySet().stream().map(e -> new HashtagInsights.Usage(e.getKey(), e.getValue())).toList();
    }

    @SuppressWarnings("unchecked")
    private List<TrendingEntity> published() {
        ArgumentCaptor<List<TrendingEntity>> saved = ArgumentCaptor.forClass(List.class);
        verify(repository).saveAll(saved.capture());
        return saved.getValue();
    }

    @Test
    @DisplayName("a rising tag with enough distinct authors is published, fastest first")
    void risingTagsPublish() {
        usage(Map.of("monsoon", 60L, "cricket", 30L, "quiet", 24L), Map.of("monsoon", 5L, "cricket", 10L));

        worker.compute();

        verify(repository).deleteScope("GLOBAL");
        List<TrendingEntity> rows = published();
        assertThat(rows).extracting(TrendingEntity::getTerm).containsExactly("monsoon", "cricket");
        assertThat(rows.getFirst().getVolume()).isEqualTo(60);
        // (60 / 5) - 1 and (30 / 10) - 1.
        assertThat(rows.get(0).getVelocity()).isEqualTo(11.0f);
        assertThat(rows.get(1).getVelocity()).isEqualTo(2.0f);
        assertThat(rows).allSatisfy(row -> assertThat(row.getComputedAt()).isEqualTo(NOW));
    }

    @Test
    @DisplayName("24 authors is one short of the threshold, however fast it is rising")
    void belowThresholdNeverTrends() {
        usage(Map.of("almost", 24L), Map.of());

        worker.compute();

        verify(repository).deleteScope("GLOBAL");
        verify(repository, never()).saveAll(any());
    }

    @Test
    @DisplayName("a popular but flat tag is not trending: the list is cleared rather than showing it")
    void flatIsNotTrending() {
        usage(Map.of("goodmorning", 400L), Map.of("goodmorning", 400L));

        worker.compute();

        verify(repository).deleteScope("GLOBAL");
        verify(repository, never()).saveAll(any());
    }

    @Test
    @DisplayName("a brand-new tag is measured against a floor, not against zero")
    void newTagUsesFloor() {
        usage(Map.of("launch", 30L), Map.of());

        worker.compute();

        assertThat(published()).singleElement().satisfies(row -> assertThat(row.getVelocity()).isEqualTo(9.0f));
    }

    @Test
    @DisplayName("no public hashtag use at all leaves the previous list in place")
    void nothingRecentKeepsList() {
        usage(Map.of(), Map.of());

        worker.compute();

        verify(repository, never()).deleteScope(any());
        verify(repository, never()).saveAll(any());
    }
}
