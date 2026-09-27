package com.nexora.feed.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/** {@link FeedInterest}: the ranker's tag-overlap term. */
class FeedInterestTest {

    @Test
    @DisplayName("a post with no hashtags, or a viewer with no signal, scores zero")
    void zeroWithoutEitherSide() {
        assertThat(FeedInterest.overlap(Set.of(), Set.of("cricket"), Set.of())).isZero();
        assertThat(FeedInterest.overlap(null, Set.of("cricket"), Set.of())).isZero();
        assertThat(FeedInterest.overlap(Set.of("cricket"), Set.of(), Set.of())).isZero();
        assertThat(FeedInterest.overlap(Set.of("cricket"), null, null)).isZero();
    }

    @Test
    @DisplayName("a followed tag on a single-tag post is a full match")
    void fullMatch() {
        assertThat(FeedInterest.overlap(Set.of("cricket"), Set.of("cricket"), Set.of())).isEqualTo(1.0);
    }

    @Test
    @DisplayName("an implied tag counts half of a followed one")
    void impliedCountsHalf() {
        assertThat(FeedInterest.overlap(Set.of("ipl"), Set.of(), Set.of("ipl"))).isEqualTo(0.5);
    }

    @Test
    @DisplayName("a tag both followed and implied counts once, at the explicit weight")
    void explicitWinsOverImplied() {
        assertThat(FeedInterest.overlap(Set.of("ipl"), Set.of("ipl"), Set.of("ipl"))).isEqualTo(1.0);
    }

    @Test
    @DisplayName("normalised by the post and saturating at two, so tag stuffing buys nothing")
    void saturatesAtTwo() {
        Set<String> tenTags = Set.of("a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "cricket");
        assertThat(FeedInterest.overlap(tenTags, Set.of("cricket"), Set.of())).isEqualTo(0.5);
        assertThat(FeedInterest.overlap(Set.of("cricket", "ipl", "x"), Set.of("cricket", "ipl"), Set.of()))
                .isEqualTo(1.0);
    }

    @Test
    @DisplayName("does not reward a viewer for following many tags: the denominator is the post's")
    void notDilutedByTheViewersBreadth() {
        Set<String> manyFollowed = Set.of("cricket", "football", "music", "travel", "books", "art");
        assertThat(FeedInterest.overlap(Set.of("cricket"), manyFollowed, Set.of())).isEqualTo(1.0);
    }

    @Test
    @DisplayName("is always within 0..1")
    void bounded() {
        Set<String> tags = Set.of("a", "b", "c", "d");
        double overlap = FeedInterest.overlap(tags, tags, tags);
        assertThat(overlap).isBetween(0.0, 1.0);
    }
}
