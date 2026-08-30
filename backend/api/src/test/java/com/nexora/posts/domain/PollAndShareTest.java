package com.nexora.posts.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.PollOptionRepository;
import com.nexora.posts.infrastructure.PollRepository;
import com.nexora.posts.infrastructure.PollVoteRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.testing.PropertiesFixture;
import org.assertj.core.api.InstanceOfAssertFactories;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The parts of polls and resharing that can be checked without a database.
 *
 * <p>The ballot validation and the two entity factories carry every rule that would otherwise be discovered
 * as a constraint violation in production, and {@link PostView.SharedPost} carries the one that would be
 * discovered as a privacy incident.
 */
class PollAndShareTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final UUID POST = Uuid7.generate();
    private static final UUID AUTHOR = Uuid7.generate();

    private final PollService polls = new PollService(
            Mockito.mock(PollRepository.class),
            Mockito.mock(PollOptionRepository.class),
            Mockito.mock(PollVoteRepository.class),
            Mockito.mock(PostRepository.class),
            Mockito.mock(PostVisibility.class),
            PropertiesFixture.defaults(),
            Clock.fixed(NOW, ZoneOffset.UTC));

    // ------------------------------------------------------------------ the ballot

    @Nested
    @DisplayName("poll options")
    class Options {

        @Test
        @DisplayName("two options differing only in case or spacing are refused rather than merged")
        void duplicatesAreRefused() {
            // Merging would change the author's ballot without telling them. Keeping both would split votes
            // arbitrarily between identical rows, making the result uninterpretable. Neither is acceptable, so
            // it is refused.
            //
            // "Yes" against "yes " is the case the comparison has to be strict enough to catch: to a voter
            // reading the ballot those are the same option, so the split-vote problem above is exactly what
            // accepting them produces.
            //
            // Asserted on the field error rather than on getMessage(), and that is not a workaround for a
            // failing assertion — it is the only correct place to look. NexoraException.validation() puts the
            // presentable text in a FieldError and leaves getMessage() as the generic VALIDATION_FAILED copy,
            // by design, because that is what the API envelope exposes as `error.message`. The previous
            // version asserted `hasMessageContaining("different")`, which could never pass whatever the
            // product did.
            //
            // The `code` is asserted rather than the `message` because `code` is the stable half of the
            // contract. Asserting the English sentence would make this test fail on a reworded string or a
            // translation, which is a change in copy rather than in behaviour.
            assertThatThrownBy(() -> attach("Yes", "yes ", "No"))
                    .isInstanceOf(NexoraException.class)
                    .asInstanceOf(InstanceOfAssertFactories.type(NexoraException.class))
                    .satisfies(thrown -> {
                        assertThat(thrown.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
                        assertThat(thrown.details())
                                .singleElement()
                                .satisfies(detail -> {
                                    assertThat(detail.field()).isEqualTo("poll.options");
                                    assertThat(detail.code()).isEqualTo("DUPLICATE_OPTION");
                                });
                    });
        }

        @Test
        @DisplayName("one option is not a question")
        void tooFewIsRefused() {
            assertThatThrownBy(() -> attach("Only this"))
                    .isInstanceOf(NexoraException.class);
        }

        @Test
        @DisplayName("a blank option is refused, not silently dropped")
        void blankIsRefused() {
            // Dropping it would leave a poll with fewer options than the author typed, which they would only
            // notice after publishing.
            assertThatThrownBy(() -> attach("Yes", "   "))
                    .isInstanceOf(NexoraException.class);
        }

        @Test
        @DisplayName("more options than the configured maximum are refused")
        void tooManyIsRefused() {
            String[] many = new String[PropertiesFixture.limits().pollOptionsMax() + 1];
            for (int index = 0; index < many.length; index++) {
                many[index] = "Option " + index;
            }
            assertThatThrownBy(() -> attach(many)).isInstanceOf(NexoraException.class);
        }

        @Test
        @DisplayName("a duration outside the permitted window is refused")
        void durationIsBounded() {
            assertThatThrownBy(() -> polls.attach(POST, new PollService.CreatePollCommand(
                    null, List.of("Yes", "No"), false, Duration.ofMinutes(1)), NOW))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> polls.attach(POST, new PollService.CreatePollCommand(
                    null, List.of("Yes", "No"), false, Duration.ofDays(30)), NOW))
                    .isInstanceOf(NexoraException.class);
        }

        private void attach(String... labels) {
            polls.attach(POST, new PollService.CreatePollCommand(
                    null, List.of(labels), false, Duration.ofHours(6)), NOW);
        }
    }

    // ------------------------------------------------------------------ the poll row

    @Nested
    @DisplayName("poll lifecycle")
    class Lifecycle {

        @Test
        @DisplayName("closes when its deadline passes")
        void closesAtDeadline() {
            var poll = PollEntity.open(Uuid7.generate(), POST, null, false,
                    NOW.plus(Duration.ofHours(1)), NOW);

            assertThat(poll.isOpenAt(NOW)).isTrue();
            assertThat(poll.isOpenAt(NOW.plus(Duration.ofMinutes(59)))).isTrue();
            // Exactly at closesAt the poll is closed, not open. A boundary that admitted one more vote would
            // make "closes at 5pm" mean "closes just after 5pm".
            assertThat(poll.isOpenAt(NOW.plus(Duration.ofHours(1)))).isFalse();
        }

        @Test
        @DisplayName("counts voters, not selections")
        void countsVotersNotSelections() {
            // The distinction that makes a multiple-choice poll readable: option counts sum past this, and a
            // percentage against their sum would be a share of selections rather than of people.
            var poll = PollEntity.open(Uuid7.generate(), POST, null, true,
                    NOW.plus(Duration.ofHours(1)), NOW);

            poll.recordVoter();
            poll.recordVoter();
            assertThat(poll.getTotalVotes()).isEqualTo(2);

            poll.withdrawVoter();
            assertThat(poll.getTotalVotes()).isEqualTo(1);

            poll.withdrawVoter();
            poll.withdrawVoter();
            assertThat(poll.getTotalVotes())
                    .as("floors at zero rather than rendering a negative headcount")
                    .isZero();
        }
    }

    // ------------------------------------------------------------------ resharing

    @Nested
    @DisplayName("PostEntity.share")
    class Share {

        @Test
        @DisplayName("refuses a REPOST that carries a body")
        void repostWithBodyIsRefused() {
            // The distinction between a repost and a quote is exactly whether there are words. A REPOST row
            // with a body would render as a quote in some clients and not others.
            assertThatThrownBy(() -> PostEntity.share(
                    Uuid7.generate(), AUTHOR, PostEntity.Kind.REPOST, POST, "some words",
                    Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, null, null, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("QUOTE");
        }

        @Test
        @DisplayName("refuses a kind that is neither a repost nor a quote")
        void wrongKindIsRefused() {
            // Mirrors posts_post_repost_target. Caught here as an argument error rather than there as a
            // constraint violation three frames down.
            assertThatThrownBy(() -> PostEntity.share(
                    Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT, POST, null,
                    Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, null, null, NOW))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        @DisplayName("refuses a share with no original")
        void missingOriginalIsRefused() {
            assertThatThrownBy(() -> PostEntity.share(
                    Uuid7.generate(), AUTHOR, PostEntity.Kind.REPOST, null, null,
                    Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, null, null, NOW))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        @DisplayName("refuses a post that shares itself")
        void selfShareIsRefused() {
            UUID id = Uuid7.generate();
            assertThatThrownBy(() -> PostEntity.share(
                    id, AUTHOR, PostEntity.Kind.QUOTE, id, "quoting myself",
                    Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, null, null, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("itself");
        }

        @Test
        @DisplayName("builds a valid repost and a valid quote")
        void validShapesAreAccepted() {
            assertThatCode(() -> PostEntity.share(
                    Uuid7.generate(), AUTHOR, PostEntity.Kind.REPOST, POST, null,
                    Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, null, null, NOW))
                    .doesNotThrowAnyException();

            PostEntity quote = PostEntity.share(
                    Uuid7.generate(), AUTHOR, PostEntity.Kind.QUOTE, POST, "worth reading",
                    Audience.FOLLOWERS, PostEntity.ReplySettings.EVERYONE, true, "en", 42L, NOW);

            assertThat(quote.getKind()).isEqualTo(PostEntity.Kind.QUOTE);
            assertThat(quote.getOriginalPostId()).isEqualTo(POST);
            assertThat(quote.getBody()).isEqualTo("worth reading");
        }
    }

    // ------------------------------------------------------------------ the embedded view

    @Nested
    @DisplayName("PostView.SharedPost")
    class Embedded {

        @Test
        @DisplayName("an unavailable original discloses nothing but its id")
        void unavailableLeaksNothing() {
            // The privacy-critical assertion of this whole feature. A quote can point at a friends-only post,
            // a deleted one, or one whose author has since blocked the viewer. If any field survived here,
            // quoting would become a general-purpose way to relay private posts — including the author's
            // identity, which is itself a disclosure when the post is from a blocked account.
            PostView.SharedPost hidden = PostView.SharedPost.unavailable(POST);

            assertThat(hidden.unavailable()).isTrue();
            assertThat(hidden.id()).isEqualTo(POST);
            assertThat(hidden.authorId()).isNull();
            assertThat(hidden.authorHandle()).isNull();
            assertThat(hidden.authorDisplayName()).isNull();
            assertThat(hidden.body()).isNull();
            assertThat(hidden.kind()).isNull();
            assertThat(hidden.createdAt()).isNull();
            assertThat(hidden.media()).isEmpty();
        }

        @Test
        @DisplayName("a visible original carries what a card needs and nothing more")
        void visibleCarriesTheCard() {
            PostView.SharedPost shown = PostView.SharedPost.of(
                    POST, AUTHOR, "someone", "Someone", "IMAGE", "hello", List.of(), NOW);

            assertThat(shown.unavailable()).isFalse();
            assertThat(shown.authorHandle()).isEqualTo("someone");
            assertThat(shown.body()).isEqualTo("hello");
        }

        @Test
        @DisplayName("the embedded type cannot itself embed, so a quote chain cannot nest")
        void cannotNest() {
            // Structural, not a runtime bound: SharedPost has no SharedPost field, so no depth counter can be
            // forgotten. Asserted by reflection because the property is about the type, not an instance.
            boolean nests = java.util.Arrays.stream(PostView.SharedPost.class.getRecordComponents())
                    .anyMatch(component -> component.getType() == PostView.SharedPost.class
                            || component.getType() == PostView.class);

            assertThat(nests)
                    .as("SharedPost must not contain a PostView or another SharedPost")
                    .isFalse();
        }
    }

    // ------------------------------------------------------------------ error codes

    @Test
    @DisplayName("the new error codes carry the statuses their call sites rely on")
    void errorCodeStatuses() {
        // RESHARE_NOT_PERMITTED is deliberately a 403 in a file whose rule prefers 404, because by the time it
        // is reachable the caller is already looking at the post. POLL_CLOSED is a 410 rather than a 409
        // because retrying differently cannot help.
        assertThat(ErrorCode.RESHARE_NOT_PERMITTED.status().value()).isEqualTo(403);
        assertThat(ErrorCode.POLL_NOT_FOUND.status().value()).isEqualTo(404);
        assertThat(ErrorCode.POLL_ALREADY_VOTED.status().value()).isEqualTo(409);
        assertThat(ErrorCode.POLL_CLOSED.status().value()).isEqualTo(410);
    }
}
