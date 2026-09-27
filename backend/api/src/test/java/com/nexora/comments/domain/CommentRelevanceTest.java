package com.nexora.comments.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

/** {@link CommentRelevance}: the RELEVANT comment order. */
class CommentRelevanceTest {

    private static final Instant NOW = Instant.parse("2026-01-10T12:00:00Z");

    @Test
    @DisplayName("deterministic for a fixed reference time, so a cursor can resume the same order")
    void deterministic() {
        Instant at = NOW.minus(Duration.ofHours(5));
        assertThat(CommentRelevance.score(4, 2, at, NOW, false, false))
                .isEqualTo(CommentRelevance.score(4, 2, at, NOW, false, false));
    }

    @Test
    @DisplayName("a reply is worth more than a reaction")
    void repliesOverReactions() {
        Instant at = NOW.minus(Duration.ofHours(1));
        assertThat(CommentRelevance.score(0, 3, at, NOW, false, false))
                .isGreaterThan(CommentRelevance.score(3, 0, at, NOW, false, false));
    }

    @Test
    @DisplayName("engagement is compressed: ten times the reactions is not ten times the score")
    void compressed() {
        Instant at = NOW.minus(Duration.ofHours(1));
        double ten = CommentRelevance.score(10, 0, at, NOW, false, false);
        double hundred = CommentRelevance.score(100, 0, at, NOW, false, false);
        assertThat(hundred).isLessThan(ten * 3);
        assertThat(hundred).isGreaterThan(ten);
    }

    @Test
    @DisplayName("recency: identical comments rank newer first")
    void recency() {
        assertThat(CommentRelevance.score(2, 1, NOW.minus(Duration.ofMinutes(10)), NOW, false, false))
                .isGreaterThan(CommentRelevance.score(2, 1, NOW.minus(Duration.ofDays(2)), NOW, false, false));
    }

    @Test
    @DisplayName("a fresh comment with no engagement is not invisible")
    void freshBonus() {
        assertThat(CommentRelevance.score(0, 0, NOW, NOW, false, false)).isPositive();
    }

    @Test
    @DisplayName("the post author's own comment, and a root they replied under, are boosted")
    void authorBoosts() {
        Instant at = NOW.minus(Duration.ofHours(2));
        double plain = CommentRelevance.score(1, 0, at, NOW, false, false);
        assertThat(CommentRelevance.score(1, 0, at, NOW, true, false)).isGreaterThan(plain);
        assertThat(CommentRelevance.score(1, 0, at, NOW, false, true)).isGreaterThan(plain);
        assertThat(CommentRelevance.score(1, 0, at, NOW, true, false))
                .isGreaterThan(CommentRelevance.score(1, 0, at, NOW, false, true));
    }

    @Test
    @DisplayName("a day-old comment the author replied to still outranks an idle fresh one")
    void authorReplyOutlastsFreshness() {
        double replied = CommentRelevance.score(3, 2, NOW.minus(Duration.ofDays(1)), NOW, false, true);
        double idleFresh = CommentRelevance.score(0, 0, NOW, NOW, false, false);
        assertThat(replied).isGreaterThan(idleFresh);
    }
}
