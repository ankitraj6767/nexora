package com.nexora.posts.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** The feeling catalogue and hashtag normalisation — the two closed vocabularies a post and a follow accept. */
class FeelingAndHashtagTest {

    @Test
    @DisplayName("feelings are looked up case-insensitively and nothing outside the catalogue is accepted")
    void feelings() {
        assertThat(Feeling.parse("grateful")).contains(Feeling.GRATEFUL);
        assertThat(Feeling.parse(" Celebrating ")).contains(Feeling.CELEBRATING);
        assertThat(Feeling.parse("furious")).isEmpty();
        assertThat(Feeling.parse("<script>")).isEmpty();
        assertThat(Feeling.parse(null)).isEmpty();
        assertThat(Feeling.parse("  ")).isEmpty();
    }

    @Test
    @DisplayName("every feeling key fits the 40-character column")
    void feelingKeysFitTheColumn() {
        for (Feeling feeling : Feeling.values()) {
            assertThat(feeling.name().length()).isLessThanOrEqualTo(40);
        }
    }

    @Test
    @DisplayName("hashtags normalise the way post text is scanned")
    void hashtags() {
        assertThat(HashtagFollows.normalise("Cricket")).isEqualTo("cricket");
        assertThat(HashtagFollows.normalise("#IPL2026")).isEqualTo("ipl2026");
        assertThat(HashtagFollows.normalise("München")).isEqualTo("münchen");
        // Consistent with the scanner, including where the scanner is limited: Devanagari vowel signs are
        // combining marks rather than letters to LinearScanner, so "#दिवाली" scans as "#द" in a post. A follow
        // must name a tag posts can actually carry, so the whole word is refused rather than silently following
        // its first letter.
        assertThat(HashtagFollows.normalise("दिवाली")).isNull();
        assertThat(HashtagFollows.normalise("snake_case")).isEqualTo("snake_case");
    }

    @Test
    @DisplayName("anything the scanner would not produce as one whole tag is refused")
    void invalidHashtags() {
        assertThat(HashtagFollows.normalise("2026")).as("digits only").isNull();
        assertThat(HashtagFollows.normalise("world-cup")).as("partial scan").isNull();
        assertThat(HashtagFollows.normalise("two words")).isNull();
        assertThat(HashtagFollows.normalise("")).isNull();
        assertThat(HashtagFollows.normalise("#")).isNull();
        assertThat(HashtagFollows.normalise(null)).isNull();
        assertThat(HashtagFollows.normalise("a".repeat(101))).isNull();
    }
}
