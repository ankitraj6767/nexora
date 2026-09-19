package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.CommunityGate;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacySettings;
// socialgraph, not privacy: the evaluator consumes `socialgraph`'s relationship record through a port, which is
// the pattern that keeps privacy ↔ socialgraph from being a cycle (MODULE_BOUNDARIES.md §4).
import com.nexora.socialgraph.api.Relationship;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.platform.error.ErrorCode;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Community posting, at the two levels that can be checked without a database.
 *
 * <p>The selection follows the standard {@code PollAndShareTest} sets: the entity factory carries the rules that
 * would otherwise be discovered as a constraint violation in production, and the evaluator stage carries the one
 * that would be discovered as a privacy incident.
 *
 * <p>The evaluator is the more important half. It is a pure function with no repositories, which is what makes it
 * enumerable — and the container stage is exactly the kind of addition that looks right and composes wrongly, so
 * the tests below are mostly about <em>composition</em>: that the container gate and the audience are ANDed, that
 * neither can override the other, and that the author short-circuit still wins.
 */
class CommunityPostTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final UUID AUTHOR = Uuid7.generate();
    private static final UUID VIEWER = Uuid7.generate();
    private static final UUID COMMUNITY = Uuid7.generate();

    private final VisibilityEvaluator evaluator = new VisibilityEvaluator();

    // ------------------------------------------------------------------ the factory

    @Nested
    @DisplayName("PostEntity.publishToCommunity")
    class Factory {

        @Test
        @DisplayName("requires a community, so an ordinary post cannot be built through it")
        void communityIsRequired() {
            // Mirrors the reasoning on the factory itself: one factory that could produce either shape would let
            // a caller build an ordinary post in a pending state, which posts_post_pending_needs_community would
            // then refuse as a constraint violation rather than a compile error.
            assertThatThrownBy(() -> PostEntity.publishToCommunity(
                    Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT, "hello", Audience.PUBLIC,
                    PostEntity.ReplySettings.EVERYONE, true, "en", null, null, false, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("publish()");
        }

        @Test
        @DisplayName("publishes immediately when the community does not review posts")
        void publishesWhenNotHeld() {
            PostEntity post = communityPost(false);

            assertThat(post.getCommunityId()).isEqualTo(COMMUNITY);
            assertThat(post.isInCommunity()).isTrue();
            assertThat(post.isPublished()).isTrue();
            assertThat(post.isPendingApproval()).isFalse();
        }

        @Test
        @DisplayName("holds the post when the community reviews posts")
        void holdsWhenReviewed() {
            PostEntity post = communityPost(true);

            // The distinction that makes approval real: a held post is not PUBLISHED, so every read path whose
            // predicate is `state = 'PUBLISHED'` excludes it without having to learn about a second column.
            assertThat(post.isPublished()).isFalse();
            assertThat(post.isPendingApproval()).isTrue();
        }

        @Test
        @DisplayName("an ordinary post is never in a community and never pending")
        void ordinaryPostIsNeither() {
            PostEntity post = PostEntity.publish(Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT,
                    "hello", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);

            assertThat(post.isInCommunity()).isFalse();
            assertThat(post.getCommunityId()).isNull();
            assertThat(post.isPendingApproval()).isFalse();
        }
    }

    @Nested
    @DisplayName("PostEntity.approve")
    class Approval {

        @Test
        @DisplayName("publishes a held post and reports that it did")
        void approvesOnce() {
            PostEntity post = communityPost(true);

            assertThat(post.approve()).isTrue();
            assertThat(post.isPublished()).isTrue();
            assertThat(post.isPendingApproval()).isFalse();
        }

        @Test
        @DisplayName("a second approval reports false rather than transitioning again")
        void isIdempotent() {
            PostEntity post = communityPost(true);
            post.approve();

            // The return value is what the caller hangs fan-out and the post counter off, so this is the
            // assertion that stops a moderator's double tap from publishing the post twice and double-counting
            // it. Two moderators working the same queue is the ordinary case, not an edge one.
            assertThat(post.approve()).isFalse();
            assertThat(post.isPublished()).isTrue();
        }

        @Test
        @DisplayName("an already-published post is not re-published")
        void refusesAnAlreadyPublishedPost() {
            PostEntity post = communityPost(false);

            assertThat(post.approve()).isFalse();
            assertThat(post.isPublished()).isTrue();
        }
    }

    // ------------------------------------------------------------------ the container stage

    @Nested
    @DisplayName("the container stage composes with the audience")
    class ContainerStage {

        @Test
        @DisplayName("a withheld container denies a PUBLIC post")
        void withheldContainerDeniesPublic() {
            // The single most important case. If the container gate were an *alternative* to the audience — which
            // is what an Audience.COMMUNITY value would have made it — a PUBLIC post in a private community would
            // be world-readable. This asserts the composition is an AND.
            PrivacyDecision decision = evaluate(Audience.PUBLIC, CommunityGate.WITHHELD, strangers());

            assertThat(decision.isDenied()).isTrue();
            assertThat(decision.rule()).isEqualTo(PrivacyDecision.Rule.CONTAINER);
        }

        @Test
        @DisplayName("a readable container does not rescue a post the audience excludes")
        void readableContainerDoesNotWidenTheAudience() {
            // The other direction, and just as important: being in a community must not grant access to a post
            // its author addressed more narrowly. Otherwise joining a community would silently widen every
            // member's audience choices.
            PrivacyDecision decision = evaluate(Audience.FRIENDS, CommunityGate.READABLE, strangers());

            assertThat(decision.isDenied()).isTrue();
            assertThat(decision.rule()).isEqualTo(PrivacyDecision.Rule.AUDIENCE);
        }

        @Test
        @DisplayName("both satisfied allows")
        void bothSatisfiedAllows() {
            PrivacyDecision decision = evaluate(Audience.PUBLIC, CommunityGate.READABLE, strangers());

            assertThat(decision.isAllowed()).isTrue();
        }

        @Test
        @DisplayName("NOT_APPLICABLE leaves an ordinary post entirely unaffected")
        void notApplicableIsTransparent() {
            PrivacyDecision withGate =
                    evaluate(Audience.PUBLIC, CommunityGate.NOT_APPLICABLE, strangers());

            assertThat(withGate.isAllowed()).isTrue();
        }

        @Test
        @DisplayName("the author reads their own held post, so they can see it is waiting")
        void authorShortCircuitStillWins() {
            // The container stage sits after the author short-circuit deliberately. Without that an author whose
            // post is held — or who has since left the community — could not see their own words, and a community
            // with approval on would look like it silently discards posts.
            PrivacyDecision decision = evaluate(Audience.PUBLIC, CommunityGate.WITHHELD, self());

            assertThat(decision.isAllowed()).isTrue();
        }

        @Test
        @DisplayName("a block still wins over a readable container")
        void blockOutranksTheContainer() {
            // Ordering assertion: the block stage is before the container stage, so two members of the same
            // community who have blocked each other do not see each other's posts by virtue of both being in it.
            PrivacyDecision decision = evaluate(Audience.PUBLIC, CommunityGate.READABLE, blocked());

            assertThat(decision.isDenied()).isTrue();
            assertThat(decision.rule()).isEqualTo(PrivacyDecision.Rule.BLOCK);
        }

        @Test
        @DisplayName("a withheld container denies as not-found, never as forbidden")
        void deniesAsNotFound() {
            // The container has already decided how much to reveal about itself: a private community answers 404
            // to non-members, so its posts must not answer 403 and confirm it exists through their content.
            PrivacyDecision decision = evaluate(Audience.PUBLIC, CommunityGate.WITHHELD, strangers());

            assertThat(decision.errorCode()).isEqualTo(ErrorCode.POST_NOT_FOUND);
        }

        @Test
        @DisplayName("a null container is treated as not-applicable rather than throwing")
        void nullContainerDoesNotThrow() {
            // Fail-safe rather than fail-closed here, and deliberately: the evaluator's contract is that no path
            // throws, and the narrow overloads pass NOT_APPLICABLE explicitly. A null arriving means a caller
            // used the widest overload without a gate, which is the ordinary-post case.
            PrivacyDecision decision = evaluate(Audience.PUBLIC, null, strangers());

            assertThat(decision.isAllowed()).isTrue();
        }
    }

    /**
     * The review stage, which exists because without it a held post is permanent.
     *
     * <p>Projected as an ordinary read, an approval queue filters out any held post whose author's audience or
     * standing ceiling does not admit the moderator — which is the default case, since a community post inherits
     * whatever audience the author's account applies. The queue then reads as empty, the post is invisible
     * everywhere including its author's own community timeline, nothing errors, and it stays
     * {@code PENDING_APPROVAL} for ever.
     *
     * <p>These tests are therefore not about a permission. They are about a state machine having no exit.
     */
    @Nested
    @DisplayName("MODERATES supersedes the audience so a held post can be reviewed")
    class ReviewStage {

        @Test
        @DisplayName("a narrower audience does not hide a held post from its moderator")
        void audienceDoesNotHideFromModerator() {
            // The regression itself. FRIENDS is what an author's default audience commonly resolves to, and under
            // READABLE this exact case denied at the AUDIENCE stage — which is how the queue came back empty.
            PrivacyDecision decision = evaluate(Audience.FRIENDS, CommunityGate.MODERATES, strangers());

            assertThat(decision.isAllowed()).isTrue();
        }

        @Test
        @DisplayName("the author's standing ceiling does not hide it either")
        void ceilingDoesNotHideFromModerator() {
            /*
             * The ceiling has to be covered separately from the audience. Sending an explicit PUBLIC audience —
             * which is what the create path now defaults a community post to — fixes the audience stage and leaves
             * the ceiling stage able to withhold the post on its own, so a fix that only addressed the audience
             * would have left the same dead end for every author who has set a ceiling.
             */
            PrivacyDecision decision = evaluator.evaluateContent(
                    principal(VIEWER),
                    account(AUTHOR),
                    strangers(),
                    ceilingOf(com.nexora.privacy.api.PrivacyLevel.FRIENDS),
                    Audience.PUBLIC,
                    false,
                    false,
                    null,
                    CommunityGate.MODERATES,
                    ErrorCode.POST_NOT_FOUND);

            assertThat(decision.isAllowed()).isTrue();
        }

        @Test
        @DisplayName("READABLE is still gated by the audience, so this is not a blanket exemption")
        void readableIsUnchanged() {
            // The control for the two above. A moderator browsing a community's ordinary timeline is projected
            // with READABLE and sees exactly what any member sees — the raise applies to the review queue only.
            PrivacyDecision decision = evaluate(Audience.FRIENDS, CommunityGate.READABLE, strangers());

            assertThat(decision.isDenied()).isTrue();
            assertThat(decision.rule()).isEqualTo(PrivacyDecision.Rule.AUDIENCE);
        }

        @Test
        @DisplayName("a block still wins, so a moderation surface is not a way around one")
        void blockStillWins() {
            // Contained rather than ideal: an author who blocks every moderator leaves their own post held for
            // ever. That fails safe — the post stays invisible to everybody — and it is the author's own action.
            PrivacyDecision decision = evaluate(Audience.PUBLIC, CommunityGate.MODERATES, blocked());

            assertThat(decision.isDenied()).isTrue();
            assertThat(decision.rule()).isEqualTo(PrivacyDecision.Rule.BLOCK);
        }

        @Test
        @DisplayName("a safety label still hides it, because the platform outranks a community")
        void labelStillWins() {
            // The reason the review path jumps to the label stage rather than returning allow(). A post the
            // platform's safety system has hidden must not resurface in a community's queue, where a community
            // moderator could publish it.
            PrivacyDecision decision = evaluator.evaluateContent(
                    principal(VIEWER),
                    account(AUTHOR),
                    strangers(),
                    PrivacySettings.defaults(AUTHOR, false),
                    Audience.PUBLIC,
                    false,
                    false,
                    hiddenLabel(),
                    CommunityGate.MODERATES,
                    ErrorCode.POST_NOT_FOUND);

            assertThat(decision.isDenied()).isTrue();
            assertThat(decision.rule()).isEqualTo(PrivacyDecision.Rule.LABEL);
        }

        @Test
        @DisplayName("a deleted post is still gone")
        void deletionStillWins() {
            PrivacyDecision decision = evaluator.evaluateContent(
                    principal(VIEWER),
                    account(AUTHOR),
                    strangers(),
                    PrivacySettings.defaults(AUTHOR, false),
                    Audience.PUBLIC,
                    false,
                    true,
                    null,
                    CommunityGate.MODERATES,
                    ErrorCode.POST_NOT_FOUND);

            assertThat(decision.isDenied()).isTrue();
            assertThat(decision.rule()).isEqualTo(PrivacyDecision.Rule.DELETED);
        }
    }

    @Nested
    @DisplayName("CommunityGate")
    class Gate {

        @Test
        @DisplayName("only WITHHELD denies")
        void onlyWithheldDenies() {
            // Guards the state distinction the enum exists for. Collapsing it to a boolean is a leak in one
            // direction and a blackout in the other, so this pins which value means "no".
            assertThat(CommunityGate.WITHHELD.denies()).isTrue();
            assertThat(CommunityGate.READABLE.denies()).isFalse();
            assertThat(CommunityGate.MODERATES.denies()).isFalse();
            assertThat(CommunityGate.NOT_APPLICABLE.denies()).isFalse();
        }

        @Test
        @DisplayName("only MODERATES supersedes the audience")
        void onlyModeratesSupersedesTheAudience() {
            // The pair above and below are the whole contract of this enum, and getting either wrong is a leak:
            // if READABLE ever superseded the audience, every member of a community would read every other
            // member's friends-only posts.
            assertThat(CommunityGate.MODERATES.supersedesAudience()).isTrue();
            assertThat(CommunityGate.READABLE.supersedesAudience()).isFalse();
            assertThat(CommunityGate.NOT_APPLICABLE.supersedesAudience()).isFalse();
            assertThat(CommunityGate.WITHHELD.supersedesAudience()).isFalse();
        }
    }

    // ------------------------------------------------------------------ fixtures

    /*
     * Built by hand rather than from a shared helper, because there is not one.
     *
     * Worth recording: TODO.md claims a 360-case evaluator matrix ("6 audiences × 10 relationship shapes × 6
     * account states"), which is what VisibilityEvaluator's own javadoc invites. No such suite exists — before
     * this file, nothing in the test sources referenced VisibilityEvaluator at all. So the class that must not be
     * got wrong was, until now, covered only indirectly through the shell suites.
     *
     * These fixtures are the minimum for the container stage. They are deliberately not a general-purpose
     * builder: writing one would invite the matrix to be added here, and it belongs in a suite of its own under
     * privacy/ where every stage can be enumerated together.
     */

    private static PostEntity communityPost(boolean held) {
        return PostEntity.publishToCommunity(Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT, "hello",
                Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null,
                COMMUNITY, held, NOW);
    }

    private PrivacyDecision evaluate(Audience audience, CommunityGate container,
                                     Relationship relationship) {
        return evaluator.evaluateContent(
                principal(VIEWER),
                account(AUTHOR),
                relationship,
                PrivacySettings.defaults(AUTHOR, false),
                audience,
                false,
                false,
                null,
                container,
                ErrorCode.POST_NOT_FOUND);
    }

    /** Two accounts with no relationship at all. */
    private static Relationship strangers() {
        return Relationship.none(VIEWER, AUTHOR);
    }

    /** The author looking at their own post. `self` is what the evaluator short-circuits on. */
    private static Relationship self() {
        return Relationship.ownAccount(AUTHOR);
    }

    /**
     * Settings carrying one explicit post-visibility ceiling and defaults for everything else.
     *
     * <p>Built by hand because {@code PrivacySettings} is a map-backed record with no builder — which is the right
     * shape for a settings catalogue and an awkward one for a single-setting fixture.
     */
    private static PrivacySettings ceilingOf(com.nexora.privacy.api.PrivacyLevel ceiling) {
        return new PrivacySettings(
                AUTHOR,
                java.util.Map.of(com.nexora.privacy.api.PrivacySetting.POST_VISIBILITY_CEILING, ceiling),
                java.util.Set.of(
                        com.nexora.privacy.api.PrivacySetting.POST_VISIBILITY_CEILING.key()),
                false);
    }

    /** A label that hides content, as a platform removal or a containment pending review does. */
    private static com.nexora.privacy.api.ContentLabel hiddenLabel() {
        return new com.nexora.privacy.api.ContentLabel(true, false, false);
    }

    /** A block in either direction — the record carries one flag for both, which is the intended semantics. */
    private static Relationship blocked() {
        return new Relationship(VIEWER, AUTHOR, false, true, false, false, false, false, false,
                false, -1);
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(
                userId,
                Uuid7.generate(),
                java.util.Set.of(),
                java.util.Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,
                // An adult, so the label stage's age gates are never the reason a case below denies.
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                java.util.Set.of(),
                null,
                null,
                "en", null);
    }

    private static AccountDirectory.Account account(UUID userId) {
        return new AccountDirectory.Account(
                userId,
                "author",
                "Author",
                // ACTIVE, so the account-state stage never denies and the container stage is what a failure is
                // attributable to.
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                "en",
                "Asia/Kolkata",
                "IN",
                null,
                false,
                false);
    }
}
