package com.nexora.analytics.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.infrastructure.AnalyticsEventStore;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
import com.nexora.platform.id.Uuid7;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** The two new rollup queries against real SQL. Runs only with {@code NEXORA_TEST_PG_URL}. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("analytics: composition and video queries (PostgreSQL)")
class FeedCompositionAndVideoMetricsDbTest {

    private static final LocalDate DAY = LocalDate.of(2026, 3, 12);
    private static final Instant FROM = DAY.atStartOfDay(ZoneOffset.UTC).toInstant();
    private static final Instant TO = FROM.plus(Duration.ofDays(1));

    private JdbcTemplate jdbc;
    private AnalyticsEventStore events;
    private AnalyticsMetricStore metrics;
    private final ActorKeyDeriver keys = new ActorKeyDeriver(PropertiesFixture.defaults());

    @BeforeEach
    void clean() {
        jdbc = ThrowawayPostgres.jdbc();
        jdbc.execute("TRUNCATE analytics_event, analytics_actor_key_link, analytics_daily_metric");
        events = new AnalyticsEventStore(jdbc, new ObjectMapper());
        metrics = new AnalyticsMetricStore(jdbc);
    }

    private void emit(UUID user, UUID session, AnalyticsEventName name, int hour, Map<String, Object> properties) {
        ActorKeyDeriver.ActorKey key = keys.derive(user);
        Instant at = FROM.plus(Duration.ofHours(hour));
        events.append(List.of(new AnalyticsEventStore.Row(Uuid7.generate(), name.wireName(), 1, at, at,
                key.key(), key.version(), null, session, "test", Map.of(), properties)));
    }

    @Test
    @DisplayName("sources[] is unnested per item with an exact total, and malformed arrays count for nothing")
    void composition() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        emit(a, null, AnalyticsEventName.FEED_IMPRESSION, 1,
                Map.of("sources", List.of("FOLLOW", "FOLLOW", "FRIEND", "RECOMMENDED")));
        emit(b, null, AnalyticsEventName.FEED_IMPRESSION, 2, Map.of("sources", List.of("follow", "PAGE")));
        emit(b, null, AnalyticsEventName.FEED_IMPRESSION, 3, Map.of("sources", "FOLLOW")); // not an array
        emit(b, null, AnalyticsEventName.FEED_IMPRESSION, 30, Map.of("sources", List.of("FOLLOW"))); // next day

        Map<String, long[]> bySource = new HashMap<>();
        for (AnalyticsMetricStore.SourceCount row : metrics.feedComposition(FROM, TO)) {
            bySource.put(row.source() == null ? "*" : row.source(), new long[]{row.items(), row.actors()});
        }
        assertThat(bySource.get("FOLLOW")).containsExactly(3, 2);
        assertThat(bySource.get("FRIEND")).containsExactly(1, 1);
        assertThat(bySource.get("PAGE")).containsExactly(1, 1);
        assertThat(bySource.get("RECOMMENDED")).containsExactly(1, 1);
        assertThat(bySource.get("*")).as("the grouping-set total").containsExactly(6, 2);
    }

    @Test
    @DisplayName("one view per session and item, furthest progress, capped, autoplay halved")
    void video() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID s1 = UUID.randomUUID();
        UUID s2 = UUID.randomUUID();
        String item = UUID.randomUUID().toString();
        // a: deliberate play, progress to 60 s.
        emit(a, s1, AnalyticsEventName.VIDEO_STARTED, 1, Map.of("itemId", item, "autoplay", false));
        emit(a, s1, AnalyticsEventName.VIDEO_25_PERCENT, 1, Map.of("itemId", item, "watchedMs", 15_000));
        emit(a, s1, AnalyticsEventName.VIDEO_75_PERCENT, 1, Map.of("itemId", item, "watchedMs", 60_000));
        // b: autoplayed, 40 s → counts 20 s.
        emit(b, s2, AnalyticsEventName.VIDEO_STARTED, 2, Map.of("itemId", item, "autoplay", true));
        emit(b, s2, AnalyticsEventName.VIDEO_SKIPPED, 2, Map.of("itemId", item, "watchedMs", 40_000));
        // a again, another session, a looping clip left running: capped at 10 minutes.
        UUID s3 = UUID.randomUUID();
        emit(a, s3, AnalyticsEventName.VIDEO_COMPLETED, 3, Map.of("itemId", item, "watchedMs", 7_200_000));
        // Garbage watchedMs is ignored.
        emit(b, s2, AnalyticsEventName.VIDEO_50_PERCENT, 2, Map.of("itemId", item, "watchedMs", "lots"));

        AnalyticsMetricStore.VideoWatch watch = metrics.videoWatch(FROM, TO).orElseThrow();
        assertThat(watch.views()).isEqualTo(3);
        assertThat(watch.viewers()).isEqualTo(2);
        assertThat(watch.weightedMs()).isEqualByComparingTo(
                String.valueOf(60_000 + 20_000 + AnalyticsMetricStore.MAX_VIDEO_VIEW_MS));
    }
}
