package com.nexora.feed.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("DiscoverRanker v2: the reading-language preference is soft")
class DiscoverRankerLanguageTest {

    private static final Instant NOW = Instant.parse("2026-01-10T12:00:00Z");
    private static final Instant HOUR_AGO = NOW.minus(Duration.ofHours(1));

    @Test
    @DisplayName("matches on the primary subtag, and never for a post or viewer without languages")
    void readsLanguage() {
        Set<String> reads = Set.of("hi", "en");
        assertThat(DiscoverRanker.readsLanguage("hi-IN", reads)).isTrue();
        assertThat(DiscoverRanker.readsLanguage("EN", reads)).isTrue();
        assertThat(DiscoverRanker.readsLanguage("ta", reads)).isFalse();
        assertThat(DiscoverRanker.readsLanguage(null, reads)).isFalse();
        assertThat(DiscoverRanker.readsLanguage("hi", Set.of())).isFalse();
        assertThat(DiscoverRanker.readsLanguage("hi", null)).isFalse();
    }

    @Test
    @DisplayName("multiplies a moving post by 1.5 and leaves the others at their full score")
    void boostsWithoutDemoting() {
        double base = DiscoverRanker.score(10, 2, 1, HOUR_AGO, NOW, 0);
        assertThat(DiscoverRanker.score(10, 2, 1, HOUR_AGO, NOW, 0, false)).isEqualTo(base);
        assertThat(DiscoverRanker.score(10, 2, 1, HOUR_AGO, NOW, 0, true))
                .isCloseTo(base * (1 + DiscoverRanker.LANGUAGE_BOOST), org.assertj.core.data.Offset.offset(1e-12));
    }

    @Test
    @DisplayName("cannot float a post nobody is engaging with")
    void cannotFloatStillPost() {
        assertThat(DiscoverRanker.score(0, 0, 0, HOUR_AGO, NOW, 1.0, true)).isZero();
    }

    @Test
    @DisplayName("a post moving much faster in another language still outranks a slow one in the viewer's")
    void staysSoft() {
        double fastOther = DiscoverRanker.score(200, 40, 10, HOUR_AGO, NOW, 0, false);
        double slowOwn = DiscoverRanker.score(3, 0, 0, HOUR_AGO, NOW, 0, true);
        assertThat(fastOther).isGreaterThan(slowOwn);
    }

    @Test
    @DisplayName("stacks with interest and reports the new version")
    void stacks() {
        double both = DiscoverRanker.score(10, 0, 0, HOUR_AGO, NOW, 1.0, true);
        double interestOnly = DiscoverRanker.score(10, 0, 0, HOUR_AGO, NOW, 1.0, false);
        assertThat(both).isGreaterThan(interestOnly);
        assertThat(DiscoverRanker.VERSION).isEqualTo(2);
    }
}
