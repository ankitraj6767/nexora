package com.nexora.feed.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

/** {@link DiscoverRanker}: engagement velocity. */
class DiscoverRankerTest {

    private static final Instant NOW = Instant.parse("2026-01-10T12:00:00Z");

    @Test
    @DisplayName("a post with no engagement scores zero, whatever its age")
    void noEngagementIsZero() {
        assertThat(DiscoverRanker.score(0, 0, 0, NOW, NOW, 0)).isZero();
        assertThat(DiscoverRanker.score(0, 0, 0, NOW, NOW, 1)).isZero();
    }

    @Test
    @DisplayName("velocity: the same engagement ranks a young post above an old one")
    void youngerIsFaster() {
        double young = DiscoverRanker.score(50, 10, 2, NOW.minus(Duration.ofHours(1)), NOW, 0);
        double old = DiscoverRanker.score(50, 10, 2, NOW.minus(Duration.ofHours(30)), NOW, 0);
        assertThat(young).isGreaterThan(old);
    }

    @Test
    @DisplayName("an older post needs much more engagement to keep up")
    void olderNeedsMore() {
        double freshModest = DiscoverRanker.score(20, 2, 0, NOW.minus(Duration.ofHours(2)), NOW, 0);
        double staleBig = DiscoverRanker.score(200, 20, 0, NOW.minus(Duration.ofHours(48)), NOW, 0);
        assertThat(freshModest).isGreaterThan(staleBig);
    }

    @Test
    @DisplayName("shares weigh more than comments, which weigh more than reactions")
    void signalOrdering() {
        Instant at = NOW.minus(Duration.ofHours(3));
        double reactions = DiscoverRanker.score(3, 0, 0, at, NOW, 0);
        double comments = DiscoverRanker.score(0, 3, 0, at, NOW, 0);
        double shares = DiscoverRanker.score(0, 0, 3, at, NOW, 0);
        assertThat(shares).isGreaterThan(comments);
        assertThat(comments).isGreaterThan(reactions);
    }

    @Test
    @DisplayName("interest multiplies: it lifts a moving post, bounded to 2x, and cannot float a still one")
    void interestMultiplies() {
        Instant at = NOW.minus(Duration.ofHours(3));
        double without = DiscoverRanker.score(10, 2, 0, at, NOW, 0);
        double with = DiscoverRanker.score(10, 2, 0, at, NOW, 1);
        assertThat(with).isEqualTo(2 * without);
        assertThat(DiscoverRanker.score(10, 2, 0, at, NOW, 50)).isEqualTo(with);
    }

    @Test
    @DisplayName("negative counts and a future timestamp are clamped")
    void clamps() {
        assertThat(DiscoverRanker.score(-5, -5, -5, NOW, NOW, 0)).isZero();
        assertThat(DiscoverRanker.score(10, 0, 0, NOW.plusSeconds(3600), NOW, 0))
                .isEqualTo(DiscoverRanker.score(10, 0, 0, NOW, NOW, 0));
    }
}
