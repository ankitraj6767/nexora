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
        // Attached vowel signs and viramas are part of the word the caller actually named.
        assertThat(HashtagFollows.normalise("दिवाली")).isEqualTo("दिवाली");
        assertThat(HashtagFollows.normalise("snake_case")).isEqualTo("snake_case");
    }

    @Test
    void ordinaryMultilingualLetterClustersMatchExtractionAndFollow() {
        for (String tag : java.util.List.of("दिवाली", "नमस्ते", "தமிழ்", "عَرَبِيّ", "Cafe\u0301")) {
            String normalised = tag.toLowerCase(java.util.Locale.ROOT);
            assertThat(HashtagFollows.normalise(tag)).isEqualTo(normalised);
            assertThat(com.nexora.platform.text.LinearScanner.hashtags("#" + tag)).containsExactly(normalised);
            var spans = com.nexora.platform.text.LinearScanner.scan("🙂 #" + tag);
            assertThat(spans).hasSize(1);
            var span = spans.getFirst();
            assertThat(span.startOffset()).isEqualTo(2);
            assertThat(span.endOffset()).isEqualTo(3 + tag.codePointCount(0, tag.length()));
            assertThat(span.value()).isEqualTo(normalised);
        }
    }

    @Test
    void marksMustAttachToLettersAndDoNotWidenMentionsOrChangeLegacyTags() {
        for (String tag : java.util.List.of("\u0301a", "a_\u0301", "a1\u0301", "a\u20dd", "2026", "\u0301")) {
            assertThat(HashtagFollows.normalise(tag)).as(tag).isNull();
        }
        assertThat(com.nexora.platform.text.LinearScanner.mentionedHandles("@alice\u0301")).containsExactly("alice");
        assertThat(HashtagFollows.normalise("München")).isEqualTo("münchen");
        assertThat(HashtagFollows.normalise("Cafe\u0301")).isNotEqualTo(HashtagFollows.normalise("Café"));
        assertThat(HashtagFollows.normalise("a" + "\u0301".repeat(99))).hasSize(100);
        assertThat(HashtagFollows.normalise("a" + "\u0301".repeat(100))).isNull();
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
