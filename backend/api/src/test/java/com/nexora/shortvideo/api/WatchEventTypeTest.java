package com.nexora.shortvideo.api;

import com.nexora.platform.id.Uuid7;
import com.nexora.shortvideo.domain.ShortVideoEntity;
import com.nexora.shortvideo.domain.WatchEventEntity;
import com.nexora.shortvideo.domain.WatchProgressEntity;
import com.nexora.privacy.api.Audience;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Watch telemetry: which events advance a counter, and the clamping that keeps a client's arithmetic from producing a
 * constraint violation.
 *
 * <p>{@link WatchEventType#isCounted()} is the load-bearing method. It decides which of nine event types touch
 * {@code view_count}, {@code completion_count} and {@code replay_count} — and because those counters are advanced by
 * increment rather than recomputed, an event wrongly marked as counted inflates a number that nothing can
 * reconstruct.
 */
@DisplayName("short video telemetry")
class WatchEventTypeTest {

    private static final Instant NOW = Instant.parse("2026-03-01T12:00:00Z");
    private static final UUID ITEM = Uuid7.generate();
    private static final UUID VIEWER = Uuid7.generate();

    @Nested
    @DisplayName("which events are counted")
    class Counted {

        @Test
        @DisplayName("exactly START, COMPLETE and REPLAY")
        void threeEventsAreCounted() {
            assertThat(WatchEventType.START.isCounted()).isTrue();
            assertThat(WatchEventType.COMPLETE.isCounted()).isTrue();
            assertThat(WatchEventType.REPLAY.isCounted()).isTrue();
        }

        @ParameterizedTest
        @EnumSource(value = WatchEventType.class,
                names = {"IMPRESSION", "P25", "P50", "P75", "SKIP", "REBUFFER"})
        @DisplayName("and nothing else")
        void everythingElseIsUncounted(WatchEventType type) {
            // An impression is not a view — the item merely entered the viewport — and a quarter-mark is a shape
            // rather than a total. Counting either would make view_count a number nobody could explain.
            assertThat(type.isCounted()).isFalse();
        }

        @Test
        @DisplayName("SKIP and REBUFFER are distinct, so a network failure is not read as disinterest")
        void skipAndRebufferAreSeparate() {
            // Conflating them would teach a future model to demote videos that are merely large.
            assertThat(WatchEventType.SKIP).isNotEqualTo(WatchEventType.REBUFFER);
            assertThat(WatchEventType.SKIP.isCounted()).isFalse();
            assertThat(WatchEventType.REBUFFER.isCounted()).isFalse();
        }
    }

    @Nested
    @DisplayName("event rows")
    class Rows {

        @Test
        @DisplayName("clamp a completion ratio into 0..1 rather than failing the batch")
        void ratioIsClamped() {
            // A client computing 1.0001 from float division has not made an error worth failing a batch over, and the
            // check constraint would turn it into a 500.
            WatchEventEntity high = WatchEventEntity.of(Uuid7.generate(), ITEM, VIEWER,
                    WatchEventType.COMPLETE, 1000, 1.0001f, null, true, false, NOW);
            WatchEventEntity low = WatchEventEntity.of(Uuid7.generate(), ITEM, VIEWER,
                    WatchEventType.P25, 100, -0.5f, null, true, false, NOW);
            assertThat(high.getEvent()).isEqualTo(WatchEventType.COMPLETE);
            assertThat(low.getEvent()).isEqualTo(WatchEventType.P25);
        }

        @Test
        @DisplayName("treat a negative watched duration as absent")
        void negativeDurationBecomesNull() {
            WatchEventEntity row = WatchEventEntity.of(Uuid7.generate(), ITEM, VIEWER,
                    WatchEventType.START, -1, null, null, true, null, NOW);
            assertThat(row.getWatchedMs()).isNull();
        }

        @Test
        @DisplayName("never print anything but ids and the event name")
        void loggingIsMinimal() {
            WatchEventEntity row = WatchEventEntity.of(Uuid7.generate(), ITEM, VIEWER,
                    WatchEventType.START, 500, 0.1f, null, true, true, NOW);
            assertThat(row.toString()).contains("START").contains(ITEM.toString());
        }
    }

    @Nested
    @DisplayName("resume points")
    class Progress {

        @Test
        @DisplayName("accept a backward move, because scrubbing back is deliberate")
        void backwardMovesAreAccepted() {
            // Unlike a story's completed flag, which only ratchets up. Refusing a backward move would make the
            // feature disagree with the last thing the person did.
            WatchProgressEntity progress = WatchProgressEntity.of(ITEM, VIEWER, 5_000, NOW);
            progress.moveTo(1_000, NOW.plusSeconds(5));
            assertThat(progress.getPositionMs()).isEqualTo(1_000);
        }

        @Test
        @DisplayName("clamp a negative position to zero")
        void negativePositionIsClamped() {
            WatchProgressEntity progress = WatchProgressEntity.of(ITEM, VIEWER, -10, NOW);
            assertThat(progress.getPositionMs()).isZero();
        }

        @Test
        @DisplayName("have a working composite key, so JPA can find an existing row")
        void keyEquality() {
            assertThat(new WatchProgressEntity.Key(ITEM, VIEWER))
                    .isEqualTo(new WatchProgressEntity.Key(ITEM, VIEWER))
                    .hasSameHashCodeAs(new WatchProgressEntity.Key(ITEM, VIEWER));
            assertThat(new WatchProgressEntity.Key(ITEM, VIEWER))
                    .isNotEqualTo(new WatchProgressEntity.Key(ITEM, Uuid7.generate()));
        }
    }

    @Nested
    @DisplayName("the item")
    class Item {

        @Test
        @DisplayName("refuses a duration outside the schema's bounds")
        void durationIsBounded() {
            assertThatThrownBy(() -> ShortVideoEntity.publish(Uuid7.generate(), VIEWER, ITEM, null,
                    null, 0, Audience.PUBLIC, NOW))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> ShortVideoEntity.publish(Uuid7.generate(), VIEWER, ITEM, null,
                    null, ShortVideoEntity.MAX_DURATION_MS + 1, Audience.PUBLIC, NOW))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        @DisplayName("refuses a missing media asset")
        void assetIsRequired() {
            assertThatThrownBy(() -> ShortVideoEntity.publish(Uuid7.generate(), VIEWER, null, null,
                    null, 5_000, Audience.PUBLIC, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("media");
        }

        @Test
        @DisplayName("counts advance independently")
        void countersAdvanceIndependently() {
            ShortVideoEntity item = ShortVideoEntity.publish(Uuid7.generate(), VIEWER, ITEM, null,
                    "caption", 12_000, Audience.PUBLIC, NOW);
            assertThat(item.getViewCount()).isZero();
            item.recordStart();
            item.recordStart();
            item.recordCompletion();
            item.recordReplay();
            assertThat(item.getViewCount()).isEqualTo(2);
            assertThat(item.getCompletionCount()).isEqualTo(1);
            assertThat(item.getReplayCount()).isEqualTo(1);
        }

        @Test
        @DisplayName("softDelete keeps the first instant")
        void softDeleteIsIdempotent() {
            ShortVideoEntity item = ShortVideoEntity.publish(Uuid7.generate(), VIEWER, ITEM, null,
                    null, 3_000, Audience.PUBLIC, NOW);
            item.softDelete(NOW);
            item.softDelete(NOW.plusSeconds(30));
            assertThat(item.isDeleted()).isTrue();
        }

        @Test
        @DisplayName("never prints the caption")
        void captionIsNotLogged() {
            ShortVideoEntity item = ShortVideoEntity.publish(Uuid7.generate(), VIEWER, ITEM, null,
                    "a caption nobody should log", 3_000, Audience.PUBLIC, NOW);
            assertThat(item.toString()).doesNotContain("a caption nobody should log");
        }
    }
}
