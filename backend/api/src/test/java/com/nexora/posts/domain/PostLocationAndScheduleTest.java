package com.nexora.posts.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.privacy.api.Audience;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Location rounding and the scheduling transitions on {@link PostEntity}. */
class PostLocationAndScheduleTest {

    private static final UUID AUTHOR = UUID.randomUUID();
    private static final Instant NOW = Instant.parse("2026-01-10T12:00:00Z");

    private static PostEntity post() {
        return PostEntity.publish(Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT, "hello", Audience.PUBLIC,
                PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }

    @Nested
    @DisplayName("location")
    class Location {

        @Test
        @DisplayName("coordinates are rounded to three decimal places, half up, whatever precision was sent")
        void roundsToThreeDecimals() {
            PostEntity post = post();
            post.setLocation("Cubbon Park", 12.9763456, 77.5929123);
            assertThat(post.getLocationLat()).isEqualByComparingTo(new BigDecimal("12.976"));
            assertThat(post.getLocationLon()).isEqualByComparingTo(new BigDecimal("77.593"));
            assertThat(post.getLocationLat().scale()).isEqualTo(3);
        }

        @Test
        @DisplayName("half-up at the boundary, and negative hemispheres round symmetrically")
        void halfUp() {
            assertThat(PostEntity.round(1.0005)).isEqualByComparingTo(new BigDecimal("1.001"));
            assertThat(PostEntity.round(-33.8688197)).isEqualByComparingTo(new BigDecimal("-33.869"));
        }

        @Test
        @DisplayName("a name alone is allowed and trimmed; a blank name is no name")
        void nameAlone() {
            PostEntity post = post();
            post.setLocation("  Home  ", null, null);
            assertThat(post.getLocationName()).isEqualTo("Home");
            assertThat(post.getLocationLat()).isNull();
            post.setLocation("   ", 10.0, 20.0);
            assertThat(post.getLocationName()).isNull();
        }

        @Test
        @DisplayName("coordinates come as a pair and within range")
        void validates() {
            PostEntity post = post();
            assertThatThrownBy(() -> post.setLocation("x", 10.0, null)).isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> post.setLocation("x", 91.0, 0.0)).isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> post.setLocation("x", 0.0, -180.5)).isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> post.setLocation("x", Double.NaN, 0.0))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> post.setLocation("x".repeat(161), null, null))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        @DisplayName("clearing removes all three fields")
        void clears() {
            PostEntity post = post();
            post.setLocation("Place", 1.0, 2.0);
            post.clearLocation();
            assertThat(post.getLocationName()).isNull();
            assertThat(post.getLocationLat()).isNull();
            assertThat(post.getLocationLon()).isNull();
        }
    }

    @Nested
    @DisplayName("scheduling")
    class Scheduling {

        @Test
        @DisplayName("holding a new post moves it to SCHEDULED with its time, as posts_post_scheduled_pair requires")
        void holds() {
            PostEntity post = post();
            Instant at = NOW.plus(Duration.ofHours(3));
            post.holdUntil(at);
            assertThat(post.getState()).isEqualTo(PostEntity.State.SCHEDULED);
            assertThat(post.isScheduled()).isTrue();
            assertThat(post.isPublished()).isFalse();
            assertThat(post.getScheduledFor()).isEqualTo(at);
        }

        @Test
        @DisplayName("only a scheduled post can be rescheduled, and only a new one scheduled")
        void transitions() {
            PostEntity published = post();
            assertThatThrownBy(() -> published.reschedule(NOW.plusSeconds(600)))
                    .isInstanceOf(IllegalStateException.class);
            PostEntity scheduled = post();
            scheduled.holdUntil(NOW.plusSeconds(600));
            assertThatThrownBy(() -> scheduled.holdUntil(NOW.plusSeconds(900)))
                    .isInstanceOf(IllegalStateException.class);
            scheduled.reschedule(NOW.plusSeconds(1200));
            assertThat(scheduled.getScheduledFor()).isEqualTo(NOW.plusSeconds(1200));
        }

        @Test
        @DisplayName("editing a scheduled post does not mark it edited — nobody has read it yet")
        void editWhileScheduledIsNotAnEdit() {
            PostEntity scheduled = post();
            scheduled.holdUntil(NOW.plusSeconds(600));
            scheduled.edit("new words", null, NOW);
            assertThat(scheduled.getEditedAt()).isNull();

            PostEntity live = post();
            live.edit("new words", null, NOW);
            assertThat(live.getEditedAt()).isEqualTo(NOW);
        }
    }
}
