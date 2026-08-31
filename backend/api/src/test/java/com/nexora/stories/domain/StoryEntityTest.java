package com.nexora.stories.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.privacy.api.Audience;
import com.nexora.stories.api.StoryKind;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link StoryEntity} construction, expiry and the audience restriction.
 *
 * <p>The expiry tests matter most. A story's whole premise is that it disappears, and the two ways to get that wrong
 * — deriving expiry from the current configuration, or letting an author lose access to their own archive — are both
 * silent.
 */
@DisplayName("StoryEntity")
class StoryEntityTest {

    private static final Instant NOW = Instant.parse("2026-03-01T12:00:00Z");
    private static final Duration DAY = Duration.ofHours(24);
    private static final UUID AUTHOR = Uuid7.generate();
    private static final UUID ASSET = Uuid7.generate();

    private static StoryEntity photo(Audience audience) {
        return StoryEntity.create(Uuid7.generate(), AUTHOR, StoryKind.PHOTO, ASSET, null, null,
                audience, DAY, NOW);
    }

    @Nested
    @DisplayName("the four permitted audiences")
    class Audiences {

        @ParameterizedTest
        @EnumSource(value = Audience.class,
                names = {"PUBLIC", "FOLLOWERS", "FRIENDS", "CLOSE_FRIENDS"})
        @DisplayName("are accepted")
        void permitted(Audience audience) {
            assertThat(StoryEntity.audienceIsPermitted(audience)).isTrue();
            assertThat(photo(audience).getAudience()).isEqualTo(audience);
        }

        @ParameterizedTest
        @EnumSource(value = Audience.class, names = {"PRIVATE", "CUSTOM"})
        @DisplayName("PRIVATE and CUSTOM are refused, matching stories_story_audience_valid")
        void refused(Audience audience) {
            // Both are valid for a post, so a client will try them. Refused in the factory rather than by the check
            // constraint, so the failure is a field error rather than a 500.
            assertThat(StoryEntity.audienceIsPermitted(audience)).isFalse();
            assertThatThrownBy(() -> photo(audience))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("audience");
        }

        @Test
        @DisplayName("the permitted set is exactly four, so a new Audience value is refused by default")
        void permittedSetIsClosed() {
            long permitted = java.util.Arrays.stream(Audience.values())
                    .filter(StoryEntity::audienceIsPermitted)
                    .count();
            assertThat(permitted)
                    .as("a sixth Audience value must not become story-eligible by being added")
                    .isEqualTo(4);
        }
    }

    @Nested
    @DisplayName("content requirements")
    class Content {

        @Test
        @DisplayName("a PHOTO or VIDEO story needs a media asset")
        void mediaKindsNeedAnAsset() {
            assertThatThrownBy(() -> StoryEntity.create(Uuid7.generate(), AUTHOR, StoryKind.PHOTO,
                    null, "caption", null, Audience.FRIENDS, DAY, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("media");
            assertThatThrownBy(() -> StoryEntity.create(Uuid7.generate(), AUTHOR, StoryKind.VIDEO,
                    null, null, null, Audience.FRIENDS, DAY, NOW))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        @DisplayName("a TEXT story needs a body and no asset")
        void textNeedsABody() {
            assertThatThrownBy(() -> StoryEntity.create(Uuid7.generate(), AUTHOR, StoryKind.TEXT,
                    null, "   ", null, Audience.FRIENDS, DAY, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("body");

            StoryEntity text = StoryEntity.create(Uuid7.generate(), AUTHOR, StoryKind.TEXT, null,
                    "hello", "#101828", Audience.PUBLIC, DAY, NOW);
            assertThat(text.getMediaAssetId()).isNull();
            assertThat(text.getKind().requiresMedia()).isFalse();
        }

        @Test
        @DisplayName("a kind is required, so a story cannot be built without one")
        void kindIsRequired() {
            assertThatThrownBy(() -> StoryEntity.create(Uuid7.generate(), AUTHOR, null, ASSET, null,
                    null, Audience.PUBLIC, DAY, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("kind");
        }
    }

    @Nested
    @DisplayName("expiry")
    class Expiry {

        @Test
        @DisplayName("is stored absolute at creation, not derived from the configured duration")
        void expiryIsAbsolute() {
            // The failure this prevents: comparing createdAt against the *current* configuration on every read.
            // Shortening the duration would retroactively expire stories people are mid-way through watching, and
            // lengthening it would resurrect stories that had already gone. Both are the same bug — a story's
            // lifetime is a promise made when it was posted.
            StoryEntity story = photo(Audience.PUBLIC);
            assertThat(story.getExpiresAt()).isEqualTo(NOW.plus(DAY));

            StoryEntity shortLived = StoryEntity.create(Uuid7.generate(), AUTHOR, StoryKind.PHOTO,
                    ASSET, null, null, Audience.PUBLIC, Duration.ofHours(1), NOW);
            assertThat(shortLived.getExpiresAt()).isEqualTo(NOW.plusSeconds(3600));
        }

        @Test
        @DisplayName("hasExpired flips exactly at the boundary")
        void expiryBoundary() {
            StoryEntity story = photo(Audience.PUBLIC);
            assertThat(story.hasExpired(NOW.plus(DAY))).isFalse();
            assertThat(story.hasExpired(NOW.plus(DAY).plusMillis(1))).isTrue();
        }

        @Test
        @DisplayName("isLiveFor is false once expired and false once deleted")
        void liveness() {
            StoryEntity story = photo(Audience.PUBLIC);
            assertThat(story.isLiveFor(NOW)).isTrue();
            assertThat(story.isLiveFor(NOW.plus(DAY).plusSeconds(1))).isFalse();

            StoryEntity deleted = photo(Audience.PUBLIC);
            deleted.softDelete(NOW);
            assertThat(deleted.isLiveFor(NOW)).isFalse();
        }
    }

    @Nested
    @DisplayName("idempotent mutations")
    class Idempotence {

        @Test
        @DisplayName("softDelete keeps the first instant, so a retry does not move the record")
        void softDeleteIsIdempotent() {
            StoryEntity story = photo(Audience.PUBLIC);
            story.softDelete(NOW);
            story.softDelete(NOW.plusSeconds(60));
            assertThat(story.getDeletedAt()).isEqualTo(NOW);
        }

        @Test
        @DisplayName("archive keeps the first instant, because the worker is at-least-once")
        void archiveIsIdempotent() {
            StoryEntity story = photo(Audience.PUBLIC);
            assertThat(story.isArchived()).isFalse();
            story.archive(NOW.plus(StoryEntity.AUTHOR_WINDOW));
            Instant first = story.getArchivedAt();
            story.archive(NOW.plus(StoryEntity.AUTHOR_WINDOW).plusSeconds(600));
            assertThat(story.getArchivedAt()).isEqualTo(first);
        }

        @Test
        @DisplayName("setViewCount sets rather than increments, and never goes negative")
        void viewCountIsSetFromSource() {
            // The view path is idempotent — a second view by the same account is not a second view — so an
            // increment would drift upward every time a client retried.
            StoryEntity story = photo(Audience.PUBLIC);
            story.setViewCount(7);
            story.setViewCount(7);
            assertThat(story.getViewCount()).isEqualTo(7);

            story.setViewCount(-3);
            assertThat(story.getViewCount()).isZero();
        }
    }

    @Nested
    @DisplayName("toString")
    class Logging {

        @Test
        @DisplayName("never prints the body, because a story's text is the whole of its content")
        void bodyIsNotLogged() {
            StoryEntity text = StoryEntity.create(Uuid7.generate(), AUTHOR, StoryKind.TEXT, null,
                    "a private thought", null, Audience.CLOSE_FRIENDS, DAY, NOW);
            assertThat(text.toString()).doesNotContain("a private thought");
        }
    }
}
