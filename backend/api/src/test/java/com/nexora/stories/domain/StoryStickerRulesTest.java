package com.nexora.stories.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.privacy.api.Audience;
import com.nexora.stories.api.StoryKind;
import com.nexora.stories.api.StoryPollResults;
import org.assertj.core.api.ThrowableAssert;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link StoryStickerRules}: the per-kind payload shapes, and the poll disclosure rule in
 * {@link StoryProjector#pollResults}.
 */
@DisplayName("Story stickers and polls")
class StoryStickerRulesTest {

    private static final Instant NOW = Instant.parse("2026-03-01T12:00:00Z");
    private static final UUID AUTHOR = Uuid7.generate();
    private static final UUID VIEWER = Uuid7.generate();

    private static void refused(String field, String code, ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(NexoraException.class, e -> {
            assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
            assertThat(e.details()).singleElement().satisfies(detail -> {
                assertThat(detail.field()).isEqualTo(field);
                assertThat(detail.code()).isEqualTo(code);
            });
        });
    }

    private static Map<String, Object> poll(String question, List<?> options) {
        return Map.of("question", question, "options", options);
    }

    @Nested
    @DisplayName("kinds")
    class Kinds {

        @Test
        @DisplayName("an unknown or missing kind is a field error, not a 500")
        void unknown() {
            refused("stickers.kind", "UNSUPPORTED", () -> StoryStickerRules.kindOf("SOUNDTRACK"));
            refused("stickers.kind", "UNSUPPORTED", () -> StoryStickerRules.kindOf(null));
            assertThat(StoryStickerRules.kindOf("POLL")).isEqualTo(StoryStickerEntity.StickerKind.POLL);
        }

        @Test
        @DisplayName("one poll per story")
        void onePoll() {
            StoryStickerRules.checkSet(List.of(StoryStickerEntity.StickerKind.POLL,
                    StoryStickerEntity.StickerKind.MENTION, StoryStickerEntity.StickerKind.MENTION));
            refused("stickers", "TOO_MANY_POLLS", () -> StoryStickerRules.checkSet(List.of(
                    StoryStickerEntity.StickerKind.POLL, StoryStickerEntity.StickerKind.POLL)));
        }

        @Test
        @DisplayName("a non-finite position is refused rather than clamped")
        void position() {
            refused("stickers.position", "INVALID", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.HASHTAG, Map.of(), Double.NaN, 0.5));
            refused("stickers.position", "INVALID", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.HASHTAG, Map.of(), 0.5, Double.POSITIVE_INFINITY));
        }
    }

    @Nested
    @DisplayName("MENTION")
    class Mention {

        @Test
        @DisplayName("keeps only the user id — a client-supplied handle is dropped")
        void rebuilt() {
            UUID target = Uuid7.generate();
            Map<String, Object> out = StoryStickerRules.normalise(StoryStickerEntity.StickerKind.MENTION,
                    Map.of("userId", target.toString(), "handle", "somebody_else", "x", 1), 0.2, 0.3);
            assertThat(out).containsExactly(Map.entry("userId", target.toString()));
        }

        @Test
        @DisplayName("requires a well-formed user id")
        void requiresId() {
            refused("stickers.payload.userId", "REQUIRED", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.MENTION, Map.of("userId", "not-a-uuid"), 0.5, 0.5));
            refused("stickers.payload.userId", "REQUIRED", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.MENTION, null, 0.5, 0.5));
        }
    }

    @Nested
    @DisplayName("POLL")
    class Poll {

        @Test
        @DisplayName("trims the question and options and drops anything else")
        void normalised() {
            Map<String, Object> out = StoryStickerRules.normalise(StoryStickerEntity.StickerKind.POLL,
                    Map.of("question", "  Tea or coffee? ", "options", List.of(" Tea", "Coffee "), "votes", 99),
                    0.5, 0.5);
            assertThat(out).containsOnlyKeys("question", "options");
            assertThat(out.get("question")).isEqualTo("Tea or coffee?");
            assertThat(out.get("options")).isEqualTo(List.of("Tea", "Coffee"));
        }

        @Test
        @DisplayName("needs two to four answers")
        void count() {
            refused("stickers.payload.options", "COUNT", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL, poll("Q?", List.of("Only")), 0.5, 0.5));
            refused("stickers.payload.options", "COUNT", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL, poll("Q?", List.of("A", "B", "C", "D", "E")), 0.5, 0.5));
            assertThat(StoryStickerRules.normalise(StoryStickerEntity.StickerKind.POLL,
                    poll("Q?", List.of("A", "B", "C", "D")), 0.5, 0.5).get("options"))
                    .isEqualTo(List.of("A", "B", "C", "D"));
        }

        @Test
        @DisplayName("refuses blank, duplicate (case-insensitive), over-long and non-text answers")
        void badOptions() {
            refused("stickers.payload.options", "BLANK", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL, poll("Q?", List.of("A", "  ")), 0.5, 0.5));
            refused("stickers.payload.options", "DUPLICATE", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL, poll("Q?", List.of("Yes", "yes")), 0.5, 0.5));
            refused("stickers.payload.options", "TOO_LONG", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL,
                    poll("Q?", List.of("A", "x".repeat(StoryStickerRules.POLL_OPTION_MAX + 1))), 0.5, 0.5));
            refused("stickers.payload.options", "BLANK", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL, poll("Q?", List.of("A", 7)), 0.5, 0.5));
            refused("stickers.payload.options", "REQUIRED", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL, Map.of("question", "Q?"), 0.5, 0.5));
        }

        @Test
        @DisplayName("needs a question of at most the ceiling, counted in code points")
        void question() {
            refused("stickers.payload.question", "REQUIRED", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL, poll("   ", List.of("A", "B")), 0.5, 0.5));
            refused("stickers.payload.question", "TOO_LONG", () -> StoryStickerRules.normalise(
                    StoryStickerEntity.StickerKind.POLL,
                    poll("q".repeat(StoryStickerRules.POLL_QUESTION_MAX + 1), List.of("A", "B")), 0.5, 0.5));
            // Eighty emoji are eighty characters to the person typing them, though 160 UTF-16 units.
            String emoji = "\uD83D\uDE00".repeat(StoryStickerRules.POLL_QUESTION_MAX);
            assertThat(StoryStickerRules.normalise(StoryStickerEntity.StickerKind.POLL,
                    poll(emoji, List.of("A", "B")), 0.5, 0.5).get("question")).isEqualTo(emoji);
        }
    }

    @Nested
    @DisplayName("poll results disclosure")
    class Disclosure {

        private final Map<String, Object> payload = Map.of("question", "Q?", "options", List.of("A", "B", "C"));
        private final Map<Integer, Long> tally = Map.of(0, 3L, 2, 1L);

        private StoryEntity story(Instant createdAt) {
            return StoryEntity.create(Uuid7.generate(), AUTHOR, StoryKind.TEXT, null, "hi", null,
                    Audience.FOLLOWERS, Duration.ofHours(24), createdAt);
        }

        @Test
        @DisplayName("a viewer who has not voted sees no counts, and may vote")
        void beforeVoting() {
            StoryPollResults results = StoryProjector.pollResults(VIEWER, story(NOW), payload, tally, null, NOW);
            assertThat(results.options()).containsExactly("A", "B", "C");
            assertThat(results.counts()).isNull();
            assertThat(results.totalVotes()).isNull();
            assertThat(results.viewerVote()).isNull();
            assertThat(results.canVote()).isTrue();
        }

        @Test
        @DisplayName("a voter sees index-aligned counts and their own vote, and may not vote again")
        void afterVoting() {
            StoryPollResults results = StoryProjector.pollResults(VIEWER, story(NOW), payload, tally, 2, NOW);
            assertThat(results.counts()).containsExactly(3L, 0L, 1L);
            assertThat(results.totalVotes()).isEqualTo(4L);
            assertThat(results.viewerVote()).isEqualTo(2);
            assertThat(results.canVote()).isFalse();
        }

        @Test
        @DisplayName("the author sees counts and never votes")
        void author() {
            StoryPollResults results = StoryProjector.pollResults(AUTHOR, story(NOW), payload, tally, null, NOW);
            assertThat(results.counts()).containsExactly(3L, 0L, 1L);
            assertThat(results.canVote()).isFalse();
            assertThat(results.viewerVote()).isNull();
        }

        @Test
        @DisplayName("an expired story's poll is closed")
        void expired() {
            StoryPollResults results = StoryProjector.pollResults(VIEWER, story(NOW.minus(Duration.ofDays(2))),
                    payload, tally, null, NOW);
            assertThat(results.canVote()).isFalse();
            assertThat(results.counts()).isNull();
        }

        @Test
        @DisplayName("an option index outside the poll is refused")
        void optionRange() {
            StoryPollService.checkOption(0, 2);
            StoryPollService.checkOption(1, 2);
            refused("optionIndex", "OUT_OF_RANGE", () -> StoryPollService.checkOption(2, 2));
            refused("optionIndex", "OUT_OF_RANGE", () -> StoryPollService.checkOption(-1, 2));
            refused("optionIndex", "REQUIRED", () -> StoryPollService.checkOption(null, 2));
        }
    }

    @Test
    @DisplayName("a story reply body is trimmed, required and capped")
    void replyBody() {
        assertThat(StoryReplyService.checkBody("  nice  ")).isEqualTo("nice");
        refused("body", "REQUIRED", () -> StoryReplyService.checkBody("   "));
        refused("body", "REQUIRED", () -> StoryReplyService.checkBody(null));
        refused("body", "TOO_LONG", () -> StoryReplyService.checkBody("x".repeat(StoryReplyService.REPLY_MAX + 1)));
    }
}
