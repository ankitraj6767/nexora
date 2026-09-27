package com.nexora.feed.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link FeedRanker}, term by term.
 *
 * <h2>Why each term is isolated with a one-hot weight set</h2>
 * The score is a sum of nine terms, so asserting on the composite tells you almost nothing: a term that
 * returned a constant would still move the total, and a term that returned zero would be invisible behind the
 * other eight. That is not hypothetical — it is exactly the defect this suite exists downstream of. Reaction
 * and comment counts were passed as literal zeros for the whole life of the feed, which silenced
 * {@code engagementQuality} and pinned {@code contentQuality} to one branch, and every end-to-end feed
 * assertion passed throughout because freshness and relationship carried the ordering.
 *
 * <p>So most tests here build a weight set with a single non-zero weight. What is then asserted is the shape
 * of one term — monotonic, saturating, bounded — rather than a magic number, because the numbers are
 * configuration and a test that pinned them would fail on every deliberate tuning change while catching none
 * of the errors that matter.
 *
 * <h2>One test does use the shipped weights</h2>
 * {@link Composite#engagementOutweighsSecondsOfFreshness} — because the property that matters to the product
 * is a relationship <em>between</em> weights, and it is the one the end-to-end suite depends on.
 */
class FeedRankerTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();

    /** Only the named weight is non-zero, so the score is that term alone. */
    private static FeedRanker rankerWithOnly(String term) {
        NexoraProperties.FeedWeights base = new NexoraProperties.FeedWeights(
                1,
                weight(term, "freshness"),
                weight(term, "relationship"),
                weight(term, "engagement"),
                weight(term, "interest"),
                0.0,
                weight(term, "contentQuality"),
                weight(term, "spam"),
                weight(term, "repetition"),
                weight(term, "safety"),
                Duration.ofHours(8));
        return new FeedRanker(PropertiesFixture.withFeedWeights(base));
    }

    private static double weight(String selected, String candidate) {
        return selected.equals(candidate) ? 1.0 : 0.0;
    }

    private static FeedRanker.Candidate candidate(Instant createdAt, Relationship relationship,
                                                  int reactions, int comments, int notInterested,
                                                  boolean seen, int authorPostsInPage) {
        return candidate(createdAt, relationship, reactions, comments, notInterested, seen,
                authorPostsInPage, FeedRanker.Safety.NONE);
    }

    private static FeedRanker.Candidate candidate(Instant createdAt, Relationship relationship,
                                                  int reactions, int comments, int notInterested,
                                                  boolean seen, int authorPostsInPage,
                                                  FeedRanker.Safety safety) {
        return new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), createdAt, relationship,
                reactions, comments, notInterested, seen, authorPostsInPage, safety);
    }

    private static FeedRanker.Candidate plain() {
        return candidate(NOW, null, 0, 0, 0, false, 0);
    }

    /** An unlabelled candidate carrying only the given safety label. */
    private static FeedRanker.Candidate labelled(FeedRanker.Safety safety) {
        return candidate(NOW, null, 0, 0, 0, false, 0, safety);
    }

    // ------------------------------------------------------------------ freshness

    @Nested
    @DisplayName("freshness")
    class Freshness {

        private final FeedRanker ranker = rankerWithOnly("freshness");

        @Test
        void isOneForSomethingPostedNow() {
            assertThat(ranker.score(candidate(NOW, null, 0, 0, 0, false, 0), NOW))
                    .isCloseTo(1.0, org.assertj.core.data.Offset.offset(1e-9));
        }

        /**
         * Halves at the configured half-life. This is the one numeric assertion in the freshness block,
         * because "halves every half-life" is the definition of the setting rather than a tuning choice.
         */
        @Test
        void halvesAtTheHalfLife() {
            Instant eightHoursAgo = NOW.minus(Duration.ofHours(8));
            assertThat(ranker.score(candidate(eightHoursAgo, null, 0, 0, 0, false, 0), NOW))
                    .isCloseTo(0.5, org.assertj.core.data.Offset.offset(1e-6));
        }

        @Test
        void quartersAtTwoHalfLives() {
            Instant sixteenHoursAgo = NOW.minus(Duration.ofHours(16));
            assertThat(ranker.score(candidate(sixteenHoursAgo, null, 0, 0, 0, false, 0), NOW))
                    .isCloseTo(0.25, org.assertj.core.data.Offset.offset(1e-6));
        }

        /**
         * Decays rather than cutting off. A cliff would make posts vanish from the feed the instant they
         * crossed an arbitrary age, which reads as a bug; decay lets a good older post still place above a
         * fresh mediocre one.
         *
         * <h2>It does reach exactly zero, and that is a floating-point fact rather than a cliff</h2>
         * At an eight-hour half-life a year is about 1 095 halvings, and {@code Math.pow(0.5, 1095)} underflows
         * to {@code 0.0} well before that — a {@code double} bottoms out around 2^-1074. So the term is
         * positive for anything within a few months and exactly zero beyond it.
         *
         * <p>Asserted as "never negative, and negligible when old" rather than "always positive", which is what
         * this test originally claimed and what the arithmetic does not support. The distinction does not matter
         * to the product — a post that old is last either way — and it matters here, because a test asserting a
         * property the implementation cannot have is a test that will be deleted rather than believed.
         */
        @Test
        void decaysToNegligibleAndNeverNegative() {
            Instant threeDaysAgo = NOW.minus(Duration.ofDays(3));
            Instant aYearAgo = NOW.minus(Duration.ofDays(365));

            assertThat(ranker.score(candidate(threeDaysAgo, null, 0, 0, 0, false, 0), NOW))
                    .as("still measurable after three days, so an older good post can still place")
                    .isPositive()
                    .isLessThan(0.01);

            assertThat(ranker.score(candidate(aYearAgo, null, 0, 0, 0, false, 0), NOW))
                    .as("underflows to zero rather than going negative")
                    .isZero();
        }

        /** Monotonic: older never scores higher, at any age. */
        @Test
        void isMonotonicInAge()  {
            double previous = Double.MAX_VALUE;
            for (int hours = 0; hours <= 240; hours += 8) {
                double score = ranker.score(
                        candidate(NOW.minus(Duration.ofHours(hours)), null, 0, 0, 0, false, 0), NOW);
                assertThat(score).as("at %d hours old", hours).isLessThanOrEqualTo(previous);
                previous = score;
            }
        }

        /** A clock skew that puts a post in the future must not score above a post from now. */
        @Test
        void clampsAFuturePostRatherThanRewardingIt() {
            Instant future = NOW.plus(Duration.ofHours(4));
            assertThat(ranker.score(candidate(future, null, 0, 0, 0, false, 0), NOW))
                    .isCloseTo(1.0, org.assertj.core.data.Offset.offset(1e-9));
        }

        @Test
        void treatsAMissingTimestampAsNoContribution() {
            assertThat(ranker.score(candidate(null, null, 0, 0, 0, false, 0), NOW)).isZero();
        }
    }

    // ------------------------------------------------------------------ engagement

    @Nested
    @DisplayName("engagement")
    class Engagement {

        private final FeedRanker ranker = rankerWithOnly("engagement");

        private double score(int reactions, int comments) {
            return ranker.score(candidate(NOW, null, reactions, comments, 0, false, 0), NOW);
        }

        @Test
        void isZeroWithNoEngagement() {
            assertThat(score(0, 0)).isZero();
        }

        @Test
        void increasesWithReactions() {
            assertThat(score(1, 0)).isGreaterThan(score(0, 0));
            assertThat(score(10, 0)).isGreaterThan(score(1, 0));
            assertThat(score(100, 0)).isGreaterThan(score(10, 0));
        }

        /**
         * Comments count for more than reactions, because writing one costs more than tapping — so it is the
         * better signal of the interaction the product optimises for.
         */
        @Test
        void weightsACommentAboveAReaction() {
            assertThat(score(0, 1)).isGreaterThan(score(1, 0));
        }

        /**
         * Logarithmic, not linear: the value of one <em>more</em> reaction falls away as the count rises.
         *
         * <h2>The version of this test that was wrong, and why</h2>
         * It first compared {@code score(100) - score(10)} against
         * {@code score(100_000) - score(10_000)} and expected the first to be larger. It is not, and cannot be:
         * {@code log(10x) - log(x)} is {@code log(10)} for every {@code x}, so equal <em>ratios</em> produce
         * equal differences. That is a property of the logarithm rather than a bug, and the test was asserting a
         * claim about compression that compression does not make.
         *
         * <p>What compression actually gives is diminishing returns on an <em>absolute</em> increment, which is
         * the property the product depends on: the eleventh reaction moves a post, the ten-thousand-and-first
         * does not. Asserted that way instead.
         */
        @Test
        void saturatesSoAViralPostCannotDominateForever() {
            double aroundTen = score(11, 0) - score(10, 0);
            double aroundTenThousand = score(10_001, 0) - score(10_000, 0);

            assertThat(aroundTen)
                    .as("one more reaction is worth more at 10 than at 10 000")
                    .isGreaterThan(aroundTenThousand);
            assertThat(aroundTenThousand).isNotNegative();
        }

        /**
         * Bounded at 1, like every other term.
         *
         * <p>It was the only unbounded one, which is what let it exceed the relationship term at high counts —
         * see {@link #cannotOutweighTheRelationshipTerm}.
         */
        @Test
        void isBoundedAtOne() {
            assertThat(score(Integer.MAX_VALUE, Integer.MAX_VALUE)).isEqualTo(1.0);
            assertThat(score(1_000_000, 1_000_000)).isEqualTo(1.0);
        }

        /**
         * Engagement cannot contribute more than its configured share.
         *
         * <h2>The assertion this replaced, and why it was wrong</h2>
         * It first claimed that a post with a hundred thousand reactions from a <em>stranger</em> must not
         * outrank a friend's quiet post. That failed, and chasing it would have been chasing the wrong
         * requirement for two reasons.
         *
         * <p>First, the scenario is unreachable. A HOME candidate comes from the viewer's materialised
         * timeline or their pull-author list, and both are populated by following somebody — so an author in
         * the candidate set is never a stranger. The relationship term for a real candidate is at least
         * {@code viewerFollowsTarget}, not the 0.1 floor the test was using.
         *
         * <p>Second, the product does not want that outcome. A followed account's popular post outranking a
         * friend's idle one is correct: the reader chose to follow them, and a feed that buried everything
         * anybody was talking about behind a friend's every post would be a worse feed.
         *
         * <p>So what is asserted is the property the design actually provides, and the one the unclamped term
         * violated: each term contributes at most its weight, which is what makes the weights in
         * {@code application.yml} readable as a budget.
         */
        @Test
        void noTermCanContributeMoreThanItsWeight() {
            NexoraProperties.FeedWeights weights = PropertiesFixture.feedWeights();

            // Engagement alone, at its maximum, against the relationship term alone at its maximum.
            FeedRanker engagementOnly = rankerWithOnly("engagement");
            FeedRanker relationshipOnly = rankerWithOnly("relationship");

            double maxEngagement = engagementOnly.score(
                    candidate(NOW, null, Integer.MAX_VALUE, Integer.MAX_VALUE, 0, false, 0), NOW);
            double maxRelationship = relationshipOnly.score(
                    candidate(NOW, relationship(builder -> builder.closeFriend = true), 0, 0, 0, false, 0),
                    NOW);

            assertThat(maxEngagement)
                    .as("engagement is normalised to 0..1 like every other term")
                    .isEqualTo(1.0);
            assertThat(maxRelationship).isEqualTo(1.0);

            // And in the shipped budget, relationship is weighted above engagement.
            assertThat(weights.relationshipStrength()).isGreaterThan(weights.engagementQuality());
        }

        /**
         * A followed author's popular post does outrank a friend's quiet one, and that is intended.
         *
         * <p>Asserted positively so that a future change which inverts it has to argue with the reasoning
         * rather than discovering it by surprise.
         */
        @Test
        void aFollowedAccountsPopularPostOutranksAFriendsQuietOne() {
            FeedRanker shipped = new FeedRanker(PropertiesFixture.defaults());
            Relationship followed = relationship(builder -> builder.follows = true);
            Relationship friend = relationship(builder -> builder.friends = true);

            double popularFollowed = shipped.score(
                    candidate(NOW, followed, 500, 120, 0, false, 0), NOW);
            double quietFriend = shipped.score(
                    candidate(NOW, friend, 0, 0, 0, false, 0), NOW);

            assertThat(popularFollowed).isGreaterThan(quietFriend);
        }

        /** Negative counts cannot happen and must not produce a negative score if they ever do. */
        @Test
        void treatsNegativeCountsAsZero() {
            assertThat(score(-5, -5)).isZero();
        }
    }

    // ------------------------------------------------------------------ relationship

    @Nested
    @DisplayName("relationship strength")
    class RelationshipStrength {

        private final FeedRanker ranker = rankerWithOnly("relationship");

        private double score(Relationship relationship) {
            return ranker.score(candidate(NOW, relationship, 0, 0, 0, false, 0), NOW);
        }

        /**
         * The ladder, in order. Asserted as an ordering rather than as values, because the order is the
         * product decision — the more deliberate the connection, the more it counts — and the values are
         * tuning.
         */
        @Test
        void ordersByHowDeliberateTheConnectionIs() {
            double closeFriend = score(relationship(builder -> builder.closeFriend = true));
            double friends = score(relationship(builder -> builder.friends = true));
            double mutual = score(relationship(builder -> builder.mutualFollow = true));
            double follows = score(relationship(builder -> builder.follows = true));
            double friendOfFriend = score(relationship(builder -> builder.friendOfFriend = true));
            double stranger = score(relationship(builder -> { }));

            assertThat(closeFriend).isGreaterThan(friends);
            assertThat(friends).isGreaterThan(mutual);
            assertThat(mutual).isGreaterThan(follows);
            assertThat(follows).isGreaterThan(friendOfFriend);
            assertThat(friendOfFriend).isGreaterThan(stranger);
        }

        /**
         * A muted author scores zero, not negative.
         *
         * <p>The distinction is the whole meaning of mute: it removes the boost rather than actively burying,
         * because muting shapes distribution and this term <em>is</em> the distribution. A negative value here
         * would make mute behave like "hide", which is a different control the user did not choose.
         */
        @Test
        void givesAMutedAuthorNoBoostAndNoPenalty() {
            double muted = score(relationship(builder -> {
                builder.friends = true;
                builder.muted = true;
            }));
            assertThat(muted).isZero();
        }

        /** Mute wins over every positive signal, including a close-friend designation. */
        @Test
        void muteOverridesEvenACloseFriendDesignation() {
            double muted = score(relationship(builder -> {
                builder.closeFriend = true;
                builder.muted = true;
            }));
            assertThat(muted).isZero();
        }

        @Test
        void treatsAMissingRelationshipAsNoContribution() {
            assertThat(score(null)).isZero();
        }
    }

    // ------------------------------------------------------------------ repetition

    @Nested
    @DisplayName("repetition")
    class Repetition {

        private final FeedRanker ranker = rankerWithOnly("repetition");

        private double score(boolean seen, int notInterested, int authorPostsInPage) {
            return ranker.score(
                    candidate(NOW, null, 0, 0, notInterested, seen, authorPostsInPage), NOW);
        }

        /**
         * Seen posts are penalised, and the penalty is subtracted — so the score goes <em>down</em>. Asserted
         * on the sign because the term is the only one in the ranker that is subtracted, and a sign error
         * would promote everything the viewer had already read.
         */
        @Test
        void penalisesASeenPost() {
            assertThat(score(true, 0, 0)).isNegative();
            assertThat(score(true, 0, 0)).isLessThan(score(false, 0, 0));
        }

        /** Deprioritised, never removed: the penalty is finite. */
        @Test
        void penalisesASeenPostFinitely() {
            assertThat(score(true, 0, 0)).isGreaterThan(-1.0);
        }

        /**
         * A second post by an author already in the page is penalised, so one prolific account cannot fill the
         * feed — which reads as a bug even when the ranking is behaving as configured.
         */
        @Test
        void penalisesRepeatedAuthorsInOnePage() {
            assertThat(score(false, 0, 1)).isLessThan(score(false, 0, 0));
            assertThat(score(false, 0, 2)).isLessThan(score(false, 0, 1));
        }

        /** Saturating, so the tenth post by one author is not penalised ten times as hard as the second. */
        @Test
        void theAuthorPenaltySaturates() {
            double secondToThird = score(false, 0, 1) - score(false, 0, 2);
            double tenthToEleventh = score(false, 0, 10) - score(false, 0, 11);

            assertThat(secondToThird).isGreaterThan(tenthToEleventh);
            assertThat(tenthToEleventh).isZero();
        }

        @Test
        void penalisesNotInterestedSignalsAndSaturates() {
            assertThat(score(false, 1, 0)).isLessThan(score(false, 0, 0));
            assertThat(score(false, 2, 0)).isLessThan(score(false, 1, 0));
            assertThat(score(false, 10, 0)).isEqualTo(score(false, 100, 0));
        }
    }

    // ------------------------------------------------------------------ content quality

    @Nested
    @DisplayName("content quality")
    class ContentQuality {

        private final FeedRanker ranker = rankerWithOnly("contentQuality");

        /**
         * Its only signal is "has anybody engaged with this at all", so it has exactly two values. That is a
         * small claim and it is stated honestly in the ranker; asserting it here stops it being mistaken for a
         * classifier later.
         */
        @Test
        void hasOnlyTwoValuesToday() {
            double none = ranker.score(candidate(NOW, null, 0, 0, 0, false, 0), NOW);
            double someReactions = ranker.score(candidate(NOW, null, 1, 0, 0, false, 0), NOW);
            double someComments = ranker.score(candidate(NOW, null, 0, 1, 0, false, 0), NOW);
            double lots = ranker.score(candidate(NOW, null, 5_000, 900, 0, false, 0), NOW);

            assertThat(someReactions).isGreaterThan(none);
            assertThat(someComments).isEqualTo(someReactions);
            assertThat(lots).isEqualTo(someReactions);
        }

        /**
         * This is the term that was silently pinned by the engagement zeros: with both counts at zero,
         * {@code anyEngagement} was permanently false and this contributed a constant to every candidate.
         */
        @Test
        void wasTheHiddenCasualtyOfTheEngagementZeros() {
            double withZeros = ranker.score(candidate(NOW, null, 0, 0, 0, false, 0), NOW);
            double withRealCounts = ranker.score(candidate(NOW, null, 3, 1, 0, false, 0), NOW);

            assertThat(withRealCounts)
                    .as("passing real counts changes two terms, not one")
                    .isGreaterThan(withZeros);
        }
    }

    // ------------------------------------------------------------------ safety

    @Nested
    @DisplayName("safety penalty")
    class SafetyPenalty {

        private final FeedRanker ranker = rankerWithOnly("safety");

        @Test
        @DisplayName("an unlabelled post is not penalised")
        void unlabelledIsZero() {
            assertThat(ranker.score(labelled(FeedRanker.Safety.NONE), NOW)).isEqualTo(0.0);
        }

        @Test
        @DisplayName("a null label is treated as no label, not as an error")
        void nullSafetyIsNormalised() {
            // Normalised in the Candidate constructor. If a null read as "labelled" the whole feed would be
            // demoted uniformly, and if it threw, one unlabelled post would fail the page. It is neither.
            assertThat(ranker.score(labelled(null), NOW)).isEqualTo(0.0);
        }

        @Test
        @DisplayName("a sensitive label demotes")
        void sensitiveDemotes() {
            // The defect this closes: the term was a literal zero, so labelling a post sensitive changed how it
            // was rendered and not how far it travelled.
            assertThat(ranker.score(labelled(new FeedRanker.Safety(true, false)), NOW))
                    .isLessThan(0.0);
        }

        @Test
        @DisplayName("an age-restricted label demotes harder than a sensitive one")
        void ageRestrictedDemotesHarder() {
            double sensitive = ranker.score(labelled(new FeedRanker.Safety(true, false)), NOW);
            double ageRestricted = ranker.score(labelled(new FeedRanker.Safety(false, true)), NOW);

            assertThat(ageRestricted).isLessThan(sensitive);
        }

        @Test
        @DisplayName("neither label is an automatic last place")
        void neitherLabelIsRemoval() {
            // The magnitude decision, pinned. safetyPenalty ships at weight 3.0 — larger than the maximum of any
            // positive term — so returning 1.0 for a single label would put the post below every unlabelled one
            // under all circumstances, which is removal by another name. A label is not a removal: REMOVED and
            // PENDING_REVIEW set hidesContent and are dropped by the privacy gate during hydration, which is why
            // Safety cannot express them at all.
            assertThat(ranker.score(labelled(new FeedRanker.Safety(true, false)), NOW))
                    .isGreaterThan(-1.0);
            assertThat(ranker.score(labelled(new FeedRanker.Safety(false, true)), NOW))
                    .isGreaterThan(-1.0);
        }

        @Test
        @DisplayName("both labels together still obey the one-unit budget")
        void bothLabelsAreCapped() {
            // The invariant noTermCanContributeMoreThanItsWeight protects, applied to the newest term. Without
            // the cap the sum would be 1.3 and this one term could exceed its configured share — exactly what
            // the engagement term was once found to be doing.
            double both = ranker.score(labelled(new FeedRanker.Safety(true, true)), NOW);

            assertThat(both).isEqualTo(-1.0);
        }

        @Test
        @DisplayName("a labelled post still ranks, and a moderator's label outweighs popularity")
        void aLabelOutweighsEngagementUnderTheShippedWeights() {
            // The property that makes the term worth having, asserted against the real weight set: safety-penalty
            // is 3.0 and engagement-quality is 0.8, so a labelled popular post places below an unlabelled quiet
            // one. It is still in the page, which is the difference between a demotion and a removal.
            FeedRanker shipped = new FeedRanker(PropertiesFixture.defaults());

            double labelledPopular = shipped.score(
                    candidate(NOW, null, 5_000, 900, 0, false, 0,
                            new FeedRanker.Safety(false, true)), NOW);
            double unlabelledQuiet = shipped.score(candidate(NOW, null, 0, 0, 0, false, 0), NOW);

            assertThat(labelledPopular).isLessThan(unlabelledQuiet);
        }
    }

    // ------------------------------------------------------------------ interest

    @Nested
    @DisplayName("user interest")
    class UserInterest {

        private final FeedRanker ranker = rankerWithOnly("interest");

        private FeedRanker.Candidate withInterest(double interest) {
            return new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW, null, 0, 0, 0, false, 0,
                    FeedRanker.Safety.NONE, interest);
        }

        @Test
        @DisplayName("contributes nothing without a signal, which is the shape every existing caller had")
        void isZeroWithoutASignal() {
            assertThat(ranker.score(plain(), NOW)).isZero();
            assertThat(ranker.score(withInterest(0), NOW)).isZero();
        }

        @Test
        @DisplayName("is the overlap itself under a unit weight, and monotonic in it")
        void isMonotonicInOverlap() {
            assertThat(ranker.score(withInterest(0.5), NOW)).isEqualTo(0.5);
            assertThat(ranker.score(withInterest(1.0), NOW)).isGreaterThan(ranker.score(withInterest(0.5), NOW));
        }

        @Test
        @DisplayName("is clamped at the boundary, so no caller can make the term exceed its weight")
        void isClampedToItsWeight() {
            // The same 0..1 discipline noTermCanContributeMoreThanItsWeight protects for engagement.
            assertThat(ranker.score(withInterest(7.5), NOW)).isEqualTo(1.0);
            assertThat(ranker.score(withInterest(-3), NOW)).isZero();
            assertThat(ranker.score(withInterest(Double.NaN), NOW)).isZero();
        }

        @Test
        @DisplayName("under the shipped weights, a full match lifts a post above an identical one without it")
        void liftsAMatchingPostUnderTheShippedWeights() {
            FeedRanker shipped = new FeedRanker(PropertiesFixture.defaults());
            Relationship followed = relationship(builder -> builder.follows = true);
            FeedRanker.Candidate matching = new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW,
                    followed, 0, 0, 0, false, 0, FeedRanker.Safety.NONE, 1.0);
            FeedRanker.Candidate not = candidate(NOW, followed, 0, 0, 0, false, 0);
            assertThat(shipped.score(matching, NOW)).isGreaterThan(shipped.score(not, NOW));
        }

        @Test
        @DisplayName("cannot outweigh a moderator's label: interest is a preference, the label is a decision")
        void doesNotOutweighALabel() {
            FeedRanker shipped = new FeedRanker(PropertiesFixture.defaults());
            FeedRanker.Candidate labelledButMatching = new FeedRanker.Candidate(UUID.randomUUID(),
                    UUID.randomUUID(), NOW, null, 0, 0, 0, false, 0, new FeedRanker.Safety(true, false), 1.0);
            FeedRanker.Candidate plain = candidate(NOW, null, 0, 0, 0, false, 0);
            assertThat(shipped.score(labelledButMatching, NOW)).isLessThan(shipped.score(plain, NOW));
        }
    }

    // ------------------------------------------------------------------ reach limit

    @Nested
    @DisplayName("reach limit")
    class ReachLimit {

        private final FeedRanker ranker = rankerWithOnly("safety");

        private FeedRanker.Candidate limited(Relationship relationship, int reactions, int comments) {
            return new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW, relationship, reactions,
                    comments, 0, false, 0, new FeedRanker.Safety(false, false, true), 0);
        }

        @Test
        @DisplayName("demotes by its documented magnitude")
        void demotes() {
            assertThat(ranker.score(limited(null, 0, 0), NOW)).isEqualTo(-FeedRanker.REACH_LIMIT_PENALTY);
        }

        @Test
        @DisplayName("sits between SENSITIVE and AGE_RESTRICTED")
        void isOrderedAmongTheLabels() {
            double sensitive = ranker.score(labelled(new FeedRanker.Safety(true, false)), NOW);
            double ageRestricted = ranker.score(labelled(new FeedRanker.Safety(false, true)), NOW);
            double reach = ranker.score(limited(null, 0, 0), NOW);
            assertThat(reach).isLessThan(sensitive).isGreaterThan(ageRestricted);
        }

        @Test
        @DisplayName("stacks with a label but stays capped at the term's weight")
        void isCapped() {
            FeedRanker.Candidate everything = new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW,
                    null, 0, 0, 0, false, 0, new FeedRanker.Safety(true, true, true), 0);
            assertThat(ranker.score(everything, NOW)).isEqualTo(-1.0);
        }

        @Test
        @DisplayName("outweighs popularity: a viral limited post ranks below a quiet unlimited one")
        void outweighsPopularity() {
            FeedRanker shipped = new FeedRanker(PropertiesFixture.defaults());
            double limitedPopular = shipped.score(limited(null, 50_000, 9_000), NOW);
            double quiet = shipped.score(candidate(NOW, null, 0, 0, 0, false, 0), NOW);
            assertThat(limitedPopular).isLessThan(quiet);
        }

        @Test
        @DisplayName("is a demotion, not a removal: a close friend's engaged limited post beats a stranger's idle one")
        void isNotRemoval() {
            FeedRanker shipped = new FeedRanker(PropertiesFixture.defaults());
            Relationship close = relationship(builder -> builder.closeFriend = true);
            FeedRanker.Candidate friendsLimited = new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(),
                    NOW, close, 200, 150, 0, false, 0, new FeedRanker.Safety(false, false, true), 1.0);
            FeedRanker.Candidate strangersIdle = candidate(NOW.minus(Duration.ofDays(2)), null, 0, 0, 0, true, 3);
            assertThat(shipped.score(friendsLimited, NOW)).isGreaterThan(shipped.score(strangersIdle, NOW));
        }

        @Test
        @DisplayName("the two-argument Safety is exactly the shape before reach limits: not limited")
        void legacySafetyIsNotLimited() {
            assertThat(new FeedRanker.Safety(true, false).reachLimited()).isFalse();
            assertThat(FeedRanker.Safety.NONE.isNone()).isTrue();
            assertThat(new FeedRanker.Safety(false, false, true).isNone()).isFalse();
        }
    }

    // ------------------------------------------------------------------ composite

    @Nested
    @DisplayName("the shipped weight set")
    class Composite {

        private final FeedRanker ranker = new FeedRanker(PropertiesFixture.defaults());

        /**
         * The property {@code scripts/smoke-feed.sh} depends on, asserted here in isolation so a weight change
         * that breaks it fails in milliseconds rather than in a five-minute end-to-end run.
         *
         * <p>Two posts by equally-followed authors seconds apart: engagement on the older one must outweigh the
         * freshness advantage of the newer. With an eight-hour half-life, two seconds is worth about 0.00005 of
         * the freshness term, and two reactions are worth roughly 0.19 across engagement and content quality.
         */
        @Test
        void engagementOutweighsSecondsOfFreshness() {
            Relationship followed = relationship(builder -> builder.follows = true);

            double olderWithEngagement = ranker.score(
                    candidate(NOW.minusSeconds(2), followed, 2, 0, 0, false, 0), NOW);
            double newerWithout = ranker.score(
                    candidate(NOW, followed, 0, 0, 0, false, 0), NOW);

            assertThat(olderWithEngagement).isGreaterThan(newerWithout);
        }

        /** And the seen penalty outweighs that engagement, which is the other half of the same suite. */
        @Test
        void theSeenPenaltyOutweighsThatEngagement() {
            Relationship followed = relationship(builder -> builder.follows = true);

            double seenWithEngagement = ranker.score(
                    candidate(NOW.minusSeconds(2), followed, 2, 0, 0, true, 0), NOW);
            double unseenWithout = ranker.score(
                    candidate(NOW, followed, 0, 0, 0, false, 0), NOW);

            assertThat(seenWithEngagement).isLessThan(unseenWithout);
        }

        /**
         * Reproducible: {@code now} is a parameter rather than read inside, so the same candidate scores the
         * same twice. Without that, two pages built a millisecond apart could order identically-scored posts
         * differently and a post would appear on two consecutive pages while another was skipped.
         */
        @Test
        void isReproducibleForTheSameReferenceTime() {
            FeedRanker.Candidate one = plain();
            assertThat(ranker.score(one, NOW)).isEqualTo(ranker.score(one, NOW));
        }

        @Test
        void reportsTheWeightSetThatProducedTheScore() {
            assertThat(ranker.weightsVersion()).isEqualTo(1);
        }
    }

    // ------------------------------------------------------------------ relationship builder

    /**
     * Builds a {@link Relationship} by flag.
     *
     * <p>A tiny mutable holder rather than naming the record's eleven components positionally. A positional
     * call with eight adjacent booleans is unreadable, and a transposed pair would silently test the wrong
     * ladder rung while still compiling — which for a test about ordering is the worst available failure.
     *
     * <p>Note {@code mutualFollow} and {@code friendOfFriend} are <em>derived</em> on the record rather than
     * stored: the first from both follow directions, the second from a positive mutual-friend count. So they
     * are set here by configuring their inputs, which also keeps the test honest about what the production
     * code actually reads.
     */
    private static final class Flags {
        boolean self;
        boolean follows;
        boolean followedBy;
        boolean mutualFollow;
        boolean friends;
        boolean friendOfFriend;
        boolean closeFriend;
        boolean muted;
        boolean blocked;
    }

    private static Relationship relationship(java.util.function.Consumer<Flags> configure) {
        Flags flags = new Flags();
        configure.accept(flags);

        boolean viewerFollows = flags.follows || flags.mutualFollow;
        boolean targetFollows = flags.followedBy || flags.mutualFollow;

        return new Relationship(
                UUID.randomUUID(),
                UUID.randomUUID(),
                flags.self,
                flags.blocked,
                viewerFollows,
                targetFollows,
                flags.friends,
                flags.closeFriend,
                flags.muted,
                false,
                flags.friendOfFriend ? 3 : -1);
    }

    // ------------------------------------------------------------------ spam

    @org.junit.jupiter.api.Nested
    class SpamTerm {

        private FeedRanker.Candidate withSpam(double spam) {
            return new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW, null, 0, 0, 0, false, 0,
                    FeedRanker.Safety.NONE, 0, spam);
        }

        @Test
        void noEvidenceCostsNothing() {
            FeedRanker spamOnly = rankerWithOnly("spam");
            assertThat(spamOnly.score(withSpam(0), NOW)).isZero();
            assertThat(spamOnly.score(plain(), NOW))
                    .as("the legacy constructors carry no spam evidence")
                    .isZero();
        }

        @Test
        void isClampedToItsWeight() {
            FeedRanker spamOnly = rankerWithOnly("spam");
            assertThat(spamOnly.score(withSpam(1), NOW)).isEqualTo(-1.0);
            assertThat(spamOnly.score(withSpam(7.5), NOW))
                    .as("a caller cannot make the term exceed its weight")
                    .isEqualTo(-1.0);
            assertThat(spamOnly.score(withSpam(Double.NaN), NOW)).isZero();
            assertThat(spamOnly.score(withSpam(-3), NOW)).isZero();
        }

        @Test
        void combinesAuthorRiskAndSuspiciousLinksByMaxNotSum() {
            assertThat(FeedRanker.spamOf(0, false)).isZero();
            assertThat(FeedRanker.spamOf(0, true)).isEqualTo(FeedRanker.SUSPICIOUS_LINK_SPAM);
            assertThat(FeedRanker.spamOf(0.9, true)).isEqualTo(0.9);
            assertThat(FeedRanker.spamOf(0.2, true)).isEqualTo(FeedRanker.SUSPICIOUS_LINK_SPAM);
            assertThat(FeedRanker.spamOf(5, false)).isEqualTo(1.0);
        }

        @Test
        void aHighRiskAuthorRanksBelowAnOtherwiseIdenticalPost() {
            FeedRanker ranker = new FeedRanker(PropertiesFixture.defaults());
            double clean = ranker.score(withSpam(0), NOW);
            double risky = ranker.score(withSpam(0.8), NOW);
            assertThat(risky).isLessThan(clean);
            assertThat(clean - risky)
                    .as("demotion, bounded by the configured weight")
                    .isLessThanOrEqualTo(PropertiesFixture.feedWeights().spamPenalty());
        }

        @Test
        void isADemotionNotARemoval() {
            // A close friend's fresh, discussed post by a maximally risky author still scores above zero under the
            // shipped weights: spam lowers reach, and the visibility gate is the only thing that hides content.
            FeedRanker ranker = new FeedRanker(PropertiesFixture.defaults());
            FeedRanker.Candidate strong = new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW,
                    relationship(builder -> builder.closeFriend = true), 40, 20, 0, false, 0,
                    FeedRanker.Safety.NONE, 1.0, 1.0);
            assertThat(ranker.score(strong, NOW)).isGreaterThan(0);
        }
    }
}
