package com.nexora.stories.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.privacy.api.Audience;
import com.nexora.stories.api.StoryKind;
import org.assertj.core.api.ThrowableAssert;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** {@link StoryHighlightRules}: titles, audiences, capacity, reordering, and the cover choice. */
@DisplayName("Story highlight rules")
class StoryHighlightRulesTest {

    private static final Instant NOW = Instant.parse("2026-03-01T12:00:00Z");
    private static final UUID OWNER = Uuid7.generate();

    private static void refused(String field, String code, ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(NexoraException.class, e -> {
            assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
            assertThat(e.details()).singleElement().satisfies(detail -> {
                assertThat(detail.field()).isEqualTo(field);
                assertThat(detail.code()).isEqualTo(code);
            });
        });
    }

    @Nested
    @DisplayName("titles")
    class Titles {

        @Test
        @DisplayName("are trimmed")
        void trimmed() {
            assertThat(StoryHighlightRules.title("  Goa 2026 ")).isEqualTo("Goa 2026");
        }

        @Test
        @DisplayName("are required, capped in code points, and single-line")
        void refusedTitles() {
            refused("title", "REQUIRED", () -> StoryHighlightRules.title("   "));
            refused("title", "REQUIRED", () -> StoryHighlightRules.title(null));
            refused("title", "TOO_LONG",
                    () -> StoryHighlightRules.title("t".repeat(StoryHighlightRules.TITLE_MAX + 1)));
            refused("title", "INVALID", () -> StoryHighlightRules.title("two\nlines"));
            String emoji = "\uD83C\uDF34".repeat(StoryHighlightRules.TITLE_MAX);
            assertThat(StoryHighlightRules.title(emoji)).isEqualTo(emoji);
        }
    }

    @Nested
    @DisplayName("audiences")
    class Audiences {

        @Test
        @DisplayName("default to FOLLOWERS, never to PUBLIC")
        void defaulted() {
            assertThat(StoryHighlightRules.audience(null)).isEqualTo(Audience.FOLLOWERS);
        }

        @ParameterizedTest
        @EnumSource(value = Audience.class, names = {"PRIVATE", "CUSTOM"})
        @DisplayName("PRIVATE and CUSTOM are refused, matching stories_highlight_audience_valid")
        void refusedAudiences(Audience audience) {
            refused("audience", "NOT_PERMITTED", () -> StoryHighlightRules.audience(audience));
        }
    }

    @Nested
    @DisplayName("stories and capacity")
    class Capacity {

        @Test
        @DisplayName("initial stories are de-duplicated in order, required and capped")
        void initialStories() {
            UUID a = Uuid7.generate();
            UUID b = Uuid7.generate();
            assertThat(StoryHighlightRules.initialStories(Arrays.asList(a, b, a, null))).containsExactly(a, b);
            refused("storyIds", "REQUIRED", () -> StoryHighlightRules.initialStories(List.of()));
            refused("storyIds", "REQUIRED", () -> StoryHighlightRules.initialStories(null));
            List<UUID> tooMany = new ArrayList<>();
            for (int i = 0; i <= StoryHighlightRules.MAX_ITEMS_PER_HIGHLIGHT; i++) {
                tooMany.add(Uuid7.generate());
            }
            refused("storyIds", "TOO_MANY", () -> StoryHighlightRules.initialStories(tooMany));
        }

        @Test
        @DisplayName("the per-owner and per-highlight ceilings are exclusive of the limit")
        void ceilings() {
            StoryHighlightRules.checkCapacity(StoryHighlightRules.MAX_HIGHLIGHTS_PER_OWNER - 1);
            refused("highlights", "TOO_MANY",
                    () -> StoryHighlightRules.checkCapacity(StoryHighlightRules.MAX_HIGHLIGHTS_PER_OWNER));
            StoryHighlightRules.checkItemCapacity(StoryHighlightRules.MAX_ITEMS_PER_HIGHLIGHT - 1);
            refused("storyId", "HIGHLIGHT_FULL",
                    () -> StoryHighlightRules.checkItemCapacity(StoryHighlightRules.MAX_ITEMS_PER_HIGHLIGHT));
        }
    }

    @Nested
    @DisplayName("reordering")
    class Reorder {

        private final UUID first = Uuid7.generate();
        private final UUID second = Uuid7.generate();
        private final UUID third = Uuid7.generate();

        @Test
        @DisplayName("accepts any permutation of every highlight, and the index is the new position")
        void permutation() {
            assertThat(StoryHighlightRules.reorder(List.of(first, second, third), List.of(third, first, second)))
                    .containsExactly(third, first, second);
        }

        @Test
        @DisplayName("refuses a partial list, an extra id, and a duplicate")
        void refusedOrders() {
            refused("highlightIds", "MISMATCH",
                    () -> StoryHighlightRules.reorder(List.of(first, second, third), List.of(third, first)));
            refused("highlightIds", "MISMATCH", () -> StoryHighlightRules.reorder(List.of(first, second),
                    List.of(first, second, Uuid7.generate())));
            refused("highlightIds", "DUPLICATE", () -> StoryHighlightRules.reorder(List.of(first, second),
                    List.of(first, first)));
            refused("highlightIds", "DUPLICATE", () -> StoryHighlightRules.reorder(List.of(first),
                    Arrays.asList(first, null)));
        }

        @Test
        @DisplayName("an owner with no highlights reorders to an empty list")
        void empty() {
            assertThat(StoryHighlightRules.reorder(List.of(), List.of())).isEmpty();
            assertThat(StoryHighlightRules.reorder(List.of(), null)).isEmpty();
        }
    }

    @Nested
    @DisplayName("the cover")
    class Cover {

        private StoryEntity story() {
            return StoryEntity.create(Uuid7.generate(), OWNER, StoryKind.TEXT, null, "hi", null,
                    Audience.FOLLOWERS, Duration.ofHours(24), NOW);
        }

        @Test
        @DisplayName("is the chosen story when the viewer may see it, else the first they may see")
        void chosenOrFirst() {
            StoryEntity a = story();
            StoryEntity b = story();
            StoryHighlightEntity chosenB = StoryHighlightEntity.create(Uuid7.generate(), OWNER, "Trip",
                    Audience.PUBLIC, b.getId(), 0, NOW);
            assertThat(StoryHighlightService.cover(chosenB, List.of(a, b))).isSameAs(b);
            // The chosen cover is not visible to this viewer (a narrower audience, a label): fall back.
            assertThat(StoryHighlightService.cover(chosenB, List.of(a))).isSameAs(a);
            assertThat(StoryHighlightService.cover(chosenB, List.of())).isNull();
        }
    }
}
