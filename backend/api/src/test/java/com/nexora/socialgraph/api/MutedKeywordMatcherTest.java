package com.nexora.socialgraph.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The one matching rule every keyword-mute consumer shares: whole word, case- and diacritic-insensitive, hashtags
 * included, bounded.
 */
@DisplayName("MutedKeywordMatcher")
class MutedKeywordMatcherTest {

    private static MutedKeywordMatcher of(String... keywords) {
        return MutedKeywordMatcher.of(List.of(keywords));
    }

    @Nested
    @DisplayName("whole words, folded")
    class WholeWords {

        @Test
        @DisplayName("case and diacritics do not matter, in either the keyword or the text")
        void foldsCaseAndAccents() {
            assertThat(of("café").matches("Meet me at the CAFE later")).isTrue();
            assertThat(of("cafe").matches("Le Café, obviously")).isTrue();
            assertThat(of("Ångström").matches("measured in angstrom units")).isTrue();
        }

        @Test
        @DisplayName("a word inside a longer word is not a match")
        void wholeWordOnly() {
            MutedKeywordMatcher cat = of("cat");
            assertThat(cat.matches("category theory")).isFalse();
            assertThat(cat.matches("concatenate")).isFalse();
            assertThat(cat.matches("my Cat!")).isTrue();
            assertThat(cat.matches("cat")).isTrue();
        }

        @Test
        @DisplayName("full-width letters fold like their ASCII forms")
        void compatibilityFolding() {
            assertThat(of("spoiler").matches("ＳＰＯＩＬＥＲ ahead")).isTrue();
        }

        @Test
        @DisplayName("Indic vowel signs are kept, so distinct Hindi words stay distinct")
        void indicMarksAreNotStripped() {
            // काला (black) and कल (tomorrow/yesterday) differ only by vowel signs, which are combining marks.
            assertThat(of("काला").matches("कल मिलते हैं")).isFalse();
            assertThat(of("काला").matches("काला रंग")).isTrue();
        }
    }

    @Nested
    @DisplayName("hashtags")
    class Hashtags {

        @Test
        @DisplayName("a plain keyword matches the word and the hashtag")
        void plainMatchesHashtag() {
            assertThat(of("finale").matches("no #Finale talk please")).isTrue();
        }

        @Test
        @DisplayName("a keyword muted as #tag matches only the hashtag")
        void hashtagFormIsHashtagOnly() {
            MutedKeywordMatcher tag = of("#finale");
            assertThat(tag.matches("the #finale was wild")).isTrue();
            assertThat(tag.matches("the finale was wild")).isFalse();
        }

        @Test
        @DisplayName("a hashtag that merely starts with the keyword is not a match")
        void hashtagIsWholeWordToo() {
            assertThat(of("cat").matches("#catlover")).isFalse();
        }

        @Test
        @DisplayName("a phrase matches the words in order and the joined hashtag")
        void phrases() {
            MutedKeywordMatcher phrase = of("red wedding");
            assertThat(phrase.matches("that Red   Wedding scene")).isTrue();
            assertThat(phrase.matches("#RedWedding")).isTrue();
            assertThat(phrase.matches("wedding in red")).isFalse();
            assertThat(phrase.matches("red, then a wedding")).isFalse();
        }
    }

    @Nested
    @DisplayName("normalised storage form")
    class Normalise {

        @Test
        @DisplayName("folds, collapses spaces, keeps a single leading #, and rejects nothing-to-match")
        void storageForm() {
            assertThat(MutedKeywordMatcher.normalise("  Café   Au  Lait ")).isEqualTo("cafe au lait");
            assertThat(MutedKeywordMatcher.normalise("#Finale")).isEqualTo("#finale");
            assertThat(MutedKeywordMatcher.normalise("!!!")).isNull();
            assertThat(MutedKeywordMatcher.normalise("   ")).isNull();
            assertThat(MutedKeywordMatcher.normalise(null)).isNull();
        }

        @Test
        @DisplayName("the stored form matches what the raw form would")
        void storedFormIsEquivalent() {
            String stored = MutedKeywordMatcher.normalise("Ñandú");
            assertThat(of(stored).matches("un ñandu corre")).isTrue();
        }
    }

    @Nested
    @DisplayName("bounded cost")
    class Bounds {

        @Test
        @DisplayName("an empty list matches nothing and is NONE")
        void empty() {
            assertThat(MutedKeywordMatcher.of(List.of())).isSameAs(MutedKeywordMatcher.NONE);
            assertThat(MutedKeywordMatcher.NONE.matches("anything")).isFalse();
            assertThat(of("   ", "!!").isEmpty()).isTrue();
        }

        @Test
        @DisplayName("only the first MAX_KEYWORDS keywords are compiled")
        void keywordCap() {
            List<String> many = new ArrayList<>();
            for (int i = 0; i < MutedKeywordMatcher.MAX_KEYWORDS + 5; i++) {
                many.add("word" + i);
            }
            MutedKeywordMatcher matcher = MutedKeywordMatcher.of(many);
            assertThat(matcher.matches("word0")).isTrue();
            assertThat(matcher.matches("word" + (MutedKeywordMatcher.MAX_KEYWORDS + 1))).isFalse();
        }

        @Test
        @DisplayName("text past MAX_SCANNED_CODE_POINTS is not examined, and a long text is fast")
        void scanCap() {
            String filler = "lorem ".repeat(MutedKeywordMatcher.MAX_SCANNED_CODE_POINTS / 6 + 10);
            MutedKeywordMatcher matcher = of("needle", "a b c d e f g h", "#tag");
            long started = System.nanoTime();
            assertThat(matcher.matches(filler + " needle")).isFalse();
            assertThat(matcher.matches("needle " + filler)).isTrue();
            assertThat(System.nanoTime() - started).isLessThan(2_000_000_000L);
        }
    }
}
