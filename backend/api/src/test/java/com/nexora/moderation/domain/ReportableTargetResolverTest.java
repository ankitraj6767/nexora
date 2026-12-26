package com.nexora.moderation.domain;

import com.nexora.comments.api.CommentAccess;
import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.messaging.api.MessageAccess;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.stories.api.StoryAccess;
import com.nexora.shortvideo.api.ShortVideoAccess;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

/**
 * Report intake for the two target types that were silently unreportable.
 *
 * <h2>What was wrong</h2>
 * {@code COMMENT} and {@code STORY} fell into a branch that logged at debug and returned empty, so every report
 * on them answered {@code 404} — the same response as an unknown id. A reporter pressed the button, got an
 * error that read like the content had already gone, and had no way to tell that the platform had simply never
 * implemented it. Those are two of the surfaces where harassment most often actually happens.
 *
 * <h2>What these tests pin</h2>
 * Not "a comment can be reported" — that is one line and a smoke suite would see it. The properties worth
 * asserting are the ones that make the intake safe, and each is a way the feature could ship looking correct:
 *
 * <ul>
 *   <li>the gate is <b>not</b> bypassed, so the endpoint does not become an existence oracle for content on
 *       private posts or in closed story audiences;</li>
 *   <li>an <b>expired</b> story is unreportable, because a case whose content evaporates before review wastes
 *       the queue that child-safety reports share;</li>
 *   <li>{@code reporterIsSubject} is derived rather than assumed, because {@code TriageScorer} raises priority
 *       sharply on it and getting it always-true would flood the severe queue.</li>
 * </ul>
 */
class ReportableTargetResolverTest {

    private static final UUID REPORTER = Uuid7.generate();
    private static final UUID AUTHOR = Uuid7.generate();
    private static final UUID POST_AUTHOR = Uuid7.generate();

    private final PostAccess posts = Mockito.mock(PostAccess.class);
    private final CommentAccess comments = Mockito.mock(CommentAccess.class);
    private final StoryAccess stories = Mockito.mock(StoryAccess.class);
    private final ShortVideoAccess shortVideos = Mockito.mock(ShortVideoAccess.class);
    private final MessageAccess messages = Mockito.mock(MessageAccess.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);

    private final CommunityAccess communities = Mockito.mock(CommunityAccess.class);

    private final ReportableTargetResolver resolver =
            new ReportableTargetResolver(posts, comments, stories, shortVideos, messages, accounts, privacy, communities);

    @Nested
    @DisplayName("comments")
    class Comments {

        @Test
        void resolveToATargetOwnedByTheirAuthor() {
            UUID commentId = Uuid7.generate();
            when(comments.resolveForReader(any(), org.mockito.ArgumentMatchers.eq(commentId)))
                    .thenReturn(Optional.of(new CommentAccess.CommentFacts(
                            commentId, Uuid7.generate(), AUTHOR, POST_AUTHOR, null)));
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(adult(AUTHOR)));

            Optional<ReportableTargetResolver.Target> target =
                    resolver.resolveForReporter(principal(REPORTER), "COMMENT", commentId);

            assertThat(target).isPresent();
            assertThat(target.get().type()).isEqualTo("COMMENT");
            assertThat(target.get().id()).isEqualTo(commentId);
            assertThat(target.get().ownerId())
                    .as("the comment's author is who the case is about, not the post's author")
                    .isEqualTo(AUTHOR);
        }

        /**
         * The gate is the whole point.
         *
         * <p>{@code CommentAccess} returns empty for absent, deleted, held, hidden, on-an-invisible-post and
         * already-removed alike. This asserts the resolver passes that through rather than falling back to
         * something more permissive — a resolver that resolved a comment it could not gate would turn the
         * report endpoint into a way to confirm that a guessed comment id exists on a friends-only post.
         */
        @Test
        void areUnreportableWhenTheReportersOwnGateRefusesThem() {
            UUID commentId = Uuid7.generate();
            when(comments.resolveForReader(any(), any())).thenReturn(Optional.empty());

            assertThat(resolver.resolveForReporter(principal(REPORTER), "COMMENT", commentId))
                    .isEmpty();
        }

        /**
         * A reply aimed at the reporter is a first-person report.
         *
         * <p>{@code TriageScorer} treats that as materially more urgent, and correctly: somebody reporting a
         * reply to themselves is living with it, unlike a bystander scrolling past.
         */
        @Test
        void aReplyToTheReporterMakesThemTheSubject() {
            UUID commentId = Uuid7.generate();
            when(comments.resolveForReader(any(), any()))
                    .thenReturn(Optional.of(new CommentAccess.CommentFacts(
                            commentId, Uuid7.generate(), AUTHOR, POST_AUTHOR, REPORTER)));
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(adult(AUTHOR)));

            assertThat(resolver.resolveForReporter(principal(REPORTER), "COMMENT", commentId))
                    .get()
                    .extracting(ReportableTargetResolver.Target::reporterIsSubject)
                    .isEqualTo(true);
        }

        /** A comment on the reporter's own post is equally first-person: they see it every time they open it. */
        @Test
        void aCommentOnTheReportersOwnPostMakesThemTheSubject() {
            UUID commentId = Uuid7.generate();
            when(comments.resolveForReader(any(), any()))
                    .thenReturn(Optional.of(new CommentAccess.CommentFacts(
                            commentId, Uuid7.generate(), AUTHOR, REPORTER, null)));
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(adult(AUTHOR)));

            assertThat(resolver.resolveForReporter(principal(REPORTER), "COMMENT", commentId))
                    .get()
                    .extracting(ReportableTargetResolver.Target::reporterIsSubject)
                    .isEqualTo(true);
        }

        /**
         * A bystander is not the subject.
         *
         * <p>The assertion that stops the flag being always-true. Without it, the two tests above would pass
         * against an implementation that hard-coded {@code true}, and every comment report would land in the
         * severe queue.
         */
        @Test
        void aBystanderReportingSomebodyElsesThreadIsNotTheSubject() {
            UUID commentId = Uuid7.generate();
            when(comments.resolveForReader(any(), any()))
                    .thenReturn(Optional.of(new CommentAccess.CommentFacts(
                            commentId, Uuid7.generate(), AUTHOR, POST_AUTHOR, Uuid7.generate())));
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(adult(AUTHOR)));

            assertThat(resolver.resolveForReporter(principal(REPORTER), "COMMENT", commentId))
                    .get()
                    .extracting(ReportableTargetResolver.Target::reporterIsSubject)
                    .isEqualTo(false);
        }

        /** A minor author raises triage priority sharply, and is read from the age band rather than a birth date. */
        @Test
        void carryTheAuthorsMinorStatus() {
            UUID commentId = Uuid7.generate();
            when(comments.resolveForReader(any(), any()))
                    .thenReturn(Optional.of(new CommentAccess.CommentFacts(
                            commentId, Uuid7.generate(), AUTHOR, POST_AUTHOR, null)));
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(
                    account(AUTHOR, NexoraPrincipal.AgeBand.MINOR_13_17)));

            assertThat(resolver.resolveForReporter(principal(REPORTER), "COMMENT", commentId))
                    .get()
                    .extracting(ReportableTargetResolver.Target::ownerIsMinor)
                    .isEqualTo(true);
        }
    }

    @Nested
    @DisplayName("stories")
    class Stories {

        @Test
        void resolveWhenVisibleToTheReporter() {
            UUID storyId = Uuid7.generate();
            when(stories.summary(storyId)).thenReturn(Optional.of(summary(storyId)));
            when(stories.canView(org.mockito.ArgumentMatchers.eq(storyId), any())).thenReturn(true);
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(adult(AUTHOR)));

            Optional<ReportableTargetResolver.Target> target =
                    resolver.resolveForReporter(principal(REPORTER), "STORY", storyId);

            assertThat(target).isPresent();
            assertThat(target.get().type()).isEqualTo("STORY");
            assertThat(target.get().ownerId()).isEqualTo(AUTHOR);
        }

        /**
         * A story the reporter was never in the audience for is unreportable.
         *
         * <p>Same existence-oracle concern as everywhere else: a close-friends story must not be confirmable by
         * anybody who sends a report for its id.
         */
        @Test
        void areUnreportableWhenTheAudienceExcludesTheReporter() {
            UUID storyId = Uuid7.generate();
            when(stories.summary(storyId)).thenReturn(Optional.of(summary(storyId)));
            when(stories.canView(org.mockito.ArgumentMatchers.eq(storyId), any())).thenReturn(false);

            assertThat(resolver.resolveForReporter(principal(REPORTER), "STORY", storyId)).isEmpty();
        }

        /**
         * An expired story is unreportable, and this is the assertion worth having.
         *
         * <p>{@code StoryAccess.summary} folds expiry into "not found" on purpose, so the resolver gets empty
         * without having to know about expiry itself. The consequence is the one that matters operationally:
         * there is nothing left for a reviewer to remove, so opening a case would consume a slot in the same
         * queue that child-safety reports use and then be undecidable.
         */
        @Test
        void areUnreportableOnceExpired() {
            UUID storyId = Uuid7.generate();
            when(stories.summary(storyId)).thenReturn(Optional.empty());

            assertThat(resolver.resolveForReporter(principal(REPORTER), "STORY", storyId)).isEmpty();
            // The audience gate must not even be consulted: an expired story has no audience left to be in.
            Mockito.verify(stories, Mockito.never()).canView(any(), any());
        }

        /** A story is broadcast, not addressed, so nobody reporting one is its subject. */
        @Test
        void neverMakeTheReporterTheSubject() {
            UUID storyId = Uuid7.generate();
            when(stories.summary(storyId)).thenReturn(Optional.of(summary(storyId)));
            when(stories.canView(org.mockito.ArgumentMatchers.eq(storyId), any())).thenReturn(true);
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(adult(AUTHOR)));

            assertThat(resolver.resolveForReporter(principal(REPORTER), "STORY", storyId))
                    .get()
                    .extracting(ReportableTargetResolver.Target::reporterIsSubject)
                    .isEqualTo(false);
        }
    }

    @Nested
    @DisplayName("the types that are still unsupported")
    class StillUnsupported {

        /**
         * These must keep returning empty rather than throwing.
         *
         * <p>A client can send any string, so this branch is reachable from the open internet. An exception here
         * would be a 500 on an attacker-controlled input, and a distinguishable error would tell a caller which
         * types exist.
         */
        @Test
        void resolveToEmptyWithoutThrowing() {
            for (String type : new String[]{"PAGE", "NONSENSE", ""}) {
                assertThat(resolver.resolveForReporter(principal(REPORTER), type, Uuid7.generate()))
                        .as("%s", type)
                        .isEmpty();
            }
        }

        @Test
        void aNullTypeOrIdIsEmptyRatherThanAnException() {
            assertThat(resolver.resolveForReporter(principal(REPORTER), null, Uuid7.generate()))
                    .isEmpty();
            assertThat(resolver.resolveForReporter(principal(REPORTER), "COMMENT", null)).isEmpty();
        }

        /** Case and surrounding whitespace are normalised, so a client's formatting is not a refusal. */
        @Test
        void theTypeIsCaseAndWhitespaceInsensitive() {
            UUID commentId = Uuid7.generate();
            when(comments.resolveForReader(any(), any()))
                    .thenReturn(Optional.of(new CommentAccess.CommentFacts(
                            commentId, Uuid7.generate(), AUTHOR, POST_AUTHOR, null)));
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(adult(AUTHOR)));

            assertThat(resolver.resolveForReporter(principal(REPORTER), "  comment ", commentId))
                    .isPresent();
        }
    }

    @Nested
    @DisplayName("short videos")
    class ShortVideos {
        @Test
        void readableExactCompanionIsTheCanonicalPostTarget() {
            UUID item = Uuid7.generate();
            UUID post = Uuid7.generate();
            NexoraPrincipal reader = principal(REPORTER);
            when(shortVideos.summary(item)).thenReturn(Optional.of(video(item, post, AUTHOR)));
            when(posts.resolveForActor(reader, post))
                    .thenReturn(Optional.of(new PostAccess.PostFacts(post, AUTHOR, null)));
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(adult(AUTHOR)));
            assertThat(resolver.resolveForReporter(reader, "SHORT_VIDEO", item))
                    .isEqualTo(resolver.resolveForReporter(reader, "POST", post))
                    .isPresent();
        }

        @Test
        void unavailableOrInconsistentCompanionRemainsUnreportable() {
            UUID item = Uuid7.generate(), post = Uuid7.generate();
            NexoraPrincipal reader = principal(REPORTER);
            assertThat(resolver.resolveForReporter(reader, "SHORT_VIDEO", item)).isEmpty();
            when(shortVideos.summary(item)).thenReturn(Optional.of(video(item, null, AUTHOR)));
            assertThat(resolver.resolveForReporter(reader, "SHORT_VIDEO", item)).isEmpty();
            when(shortVideos.summary(item)).thenReturn(Optional.of(video(item, post, AUTHOR)));
            assertThat(resolver.resolveForReporter(reader, "SHORT_VIDEO", item)).isEmpty();
            when(posts.resolveForActor(reader, post))
                    .thenReturn(Optional.of(new PostAccess.PostFacts(post, POST_AUTHOR, null)));
            assertThat(resolver.resolveForReporter(reader, "SHORT_VIDEO", item)).isEmpty();
            when(posts.resolveForActor(reader, post))
                    .thenReturn(Optional.of(new PostAccess.PostFacts(Uuid7.generate(), AUTHOR, null)));
            assertThat(resolver.resolveForReporter(reader, "SHORT_VIDEO", item)).isEmpty();
            when(shortVideos.summary(item)).thenReturn(Optional.of(video(Uuid7.generate(), post, AUTHOR)));
            assertThat(resolver.resolveForReporter(reader, "SHORT_VIDEO", item)).isEmpty();
        }

        private ShortVideoAccess.Summary video(UUID item, UUID post, UUID author) {
            return new ShortVideoAccess.Summary(item, post, author, "PUBLIC", 1000, 123, Instant.EPOCH);
        }
    }

    // ------------------------------------------------------------------ fixtures

    private static StoryAccess.Summary summary(UUID storyId) {
        return new StoryAccess.Summary(
                storyId,
                AUTHOR,
                com.nexora.stories.api.StoryKind.PHOTO,
                "FOLLOWERS",
                Instant.parse("2026-09-18T08:00:00Z"),
                Instant.parse("2026-09-19T08:00:00Z"));
    }

    private static AccountDirectory.Account adult(UUID userId) {
        return account(userId, NexoraPrincipal.AgeBand.ADULT_18_PLUS);
    }

    private static AccountDirectory.Account account(UUID userId, NexoraPrincipal.AgeBand band) {
        return new AccountDirectory.Account(
                userId,
                "author",
                "Author",
                NexoraPrincipal.AccountState.ACTIVE,
                band,
                "en",
                "Asia/Kolkata",
                "IN",
                // No country. Nothing here turns on one, and leaving it null keeps these fixtures matching the
                // overwhelmingly common shape of a real account: the column has only been written since
                // registration started accepting a country.
                null,
                false,
                false);
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(
                userId,
                Uuid7.generate(),
                java.util.Set.of(),
                java.util.Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                java.util.Set.of(),
                null,
                null,
                "en", null);
    }
}
