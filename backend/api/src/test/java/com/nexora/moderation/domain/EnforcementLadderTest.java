package com.nexora.moderation.domain;

import com.nexora.moderation.domain.DecisionEntity.Action;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.util.EnumSet;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The enforcement ladder: {@link Action} and its four predicates.
 *
 * <h2>Why this is a unit test and not left to the end-to-end suite</h2>
 * Every one of these methods decides something a person lives with. A wrong answer from
 * {@code defaultStrikeWeight} means somebody accumulates strikes faster than policy says and is suspended
 * early; a wrong answer from {@code requiresSeniorApproval} means a permanent ban ships without a second
 * approver. The end-to-end suite exercises a handful of paths through this — the ones a smoke test happens to
 * take — and leaves most of the fourteen actions untouched. A pure enum method with fourteen cases is exactly
 * what a table-driven unit test is for.
 *
 * <p>Several assertions below are deliberately written as <em>properties over the whole enum</em> rather than
 * as a case list. A case list passes forever after somebody adds a fifteenth action; a property fails until
 * they decide what it should do, which is the point.
 */
class EnforcementLadderTest {

    @Nested
    @DisplayName("the two axes")
    class Axes {

        /**
         * Content and account actions are different things and must not overlap. A content action affects one
         * post; an account action affects a person. An action claiming both would be applied twice by
         * {@code EnforcementService}, once down each branch.
         */
        @ParameterizedTest
        @EnumSource(Action.class)
        void noActionIsBothContentAndAccount(Action action) {
            assertThat(action.isContentAction() && action.isAccountAction())
                    .as("%s claims both axes", action)
                    .isFalse();
        }

        @Test
        void contentActionsAreTheOnesThatTouchOnePost() {
            Set<Action> content = EnumSet.noneOf(Action.class);
            for (Action action : Action.values()) {
                if (action.isContentAction()) {
                    content.add(action);
                }
            }
            assertThat(content).containsExactlyInAnyOrder(
                    Action.CONTENT_LABEL_SENSITIVE,
                    Action.CONTENT_LABEL_AGE_RESTRICTED,
                    Action.CONTENT_REACH_LIMIT,
                    Action.CONTENT_REMOVAL,
                    Action.GEO_RESTRICTION);
        }

        @Test
        void accountActionsAreTheOnesThatAffectAPerson() {
            Set<Action> account = EnumSet.noneOf(Action.class);
            for (Action action : Action.values()) {
                if (action.isAccountAction()) {
                    account.add(action);
                }
            }
            assertThat(account).containsExactlyInAnyOrder(
                    Action.WARNING,
                    Action.FEATURE_RESTRICTION,
                    Action.TEMPORARY_SUSPENSION,
                    Action.PERMANENT_BAN,
                    Action.CLUSTER_ENFORCEMENT);
        }

        /**
         * {@code NO_ACTION} is on neither axis, which is what lets a reviewer close a case having decided the
         * report was wrong without the enforcement path running at all.
         */
        @Test
        void noActionIsOnNeitherAxis() {
            assertThat(Action.NO_ACTION.isContentAction()).isFalse();
            assertThat(Action.NO_ACTION.isAccountAction()).isFalse();
        }
    }

    @Nested
    @DisplayName("duration")
    class Durations {

        /**
         * A temporary suspension with no end is a permanent ban nobody chose to impose. Exactly two actions
         * are time-boxed, and the service refuses either without a duration.
         */
        @ParameterizedTest
        @EnumSource(Action.class)
        void onlyTheTwoTimeBoxedActionsRequireADuration(Action action) {
            boolean expected = action == Action.TEMPORARY_SUSPENSION
                    || action == Action.FEATURE_RESTRICTION;
            assertThat(action.requiresDuration())
                    .as("%s", action)
                    .isEqualTo(expected);
        }

        /** A permanent ban must never be treated as needing a duration, or it becomes temporary by accident. */
        @Test
        void aPermanentBanTakesNoDuration() {
            assertThat(Action.PERMANENT_BAN.requiresDuration()).isFalse();
        }
    }

    @Nested
    @DisplayName("senior approval")
    class SeniorApproval {

        /**
         * The two-person rule covers exactly the decisions that are irreversible from the user's point of
         * view, whatever the appeal process says on paper.
         */
        @ParameterizedTest
        @EnumSource(Action.class)
        void onlyTheIrreversibleActionsNeedASecondApprover(Action action) {
            boolean expected = action == Action.PERMANENT_BAN
                    || action == Action.LAW_ENFORCEMENT_REFERRAL;
            assertThat(action.requiresSeniorApproval())
                    .as("%s", action)
                    .isEqualTo(expected);
        }

        /**
         * A temporary suspension does not, and should not: requiring two people for every routine action is
         * how a two-person rule becomes a rubber stamp.
         */
        @Test
        void aTemporarySuspensionDoesNot() {
            assertThat(Action.TEMPORARY_SUSPENSION.requiresSeniorApproval()).isFalse();
        }
    }

    @Nested
    @DisplayName("default strike weight")
    class StrikeWeight {

        /** Nothing in the ladder may issue a negative strike, or enforcement would erase history. */
        @ParameterizedTest
        @EnumSource(Action.class)
        void isNeverNegative(Action action) {
            for (int severity = 1; severity <= 5; severity++) {
                assertThat(action.defaultStrikeWeight(severity))
                        .as("%s at severity %d", action, severity)
                        .isNotNegative();
            }
        }

        /** Four is the ladder's top, which is what {@code TriageScorer.subjectHistory} saturates against. */
        @ParameterizedTest
        @EnumSource(Action.class)
        void neverExceedsTheLadderTop(Action action) {
            for (int severity = 1; severity <= 5; severity++) {
                assertThat(action.defaultStrikeWeight(severity))
                        .as("%s at severity %d", action, severity)
                        .isLessThanOrEqualTo(4);
            }
        }

        /**
         * The bottom of the ladder costs nothing. This is the assertion that keeps the low rungs usable: if
         * every rung cost a strike, a reviewer facing a first, minor offence would have only "nothing" or
         * "start them towards suspension", and would choose nothing.
         */
        @Test
        void theBottomOfTheLadderCostsNoStrike() {
            for (int severity = 1; severity <= 5; severity++) {
                assertThat(Action.NO_ACTION.defaultStrikeWeight(severity)).isZero();
                assertThat(Action.EDUCATIONAL_NOTICE.defaultStrikeWeight(severity)).isZero();
                assertThat(Action.CONTENT_LABEL_SENSITIVE.defaultStrikeWeight(severity)).isZero();
                assertThat(Action.CONTENT_LABEL_AGE_RESTRICTED.defaultStrikeWeight(severity)).isZero();
                assertThat(Action.CONTENT_REACH_LIMIT.defaultStrikeWeight(severity)).isZero();
                assertThat(Action.GEO_RESTRICTION.defaultStrikeWeight(severity)).isZero();
            }
        }

        /**
         * An educational notice costing nothing is the single most load-bearing zero in the ladder, and it is
         * asserted on its own so that a future "tidy-up" that gives every action a weight has to delete this
         * test and explain why.
         */
        @Test
        void anEducationalNoticeNeverCostsAStrikeAtAnySeverity() {
            for (int severity = 0; severity <= 10; severity++) {
                assertThat(Action.EDUCATIONAL_NOTICE.defaultStrikeWeight(severity))
                        .as("severity %d", severity)
                        .isZero();
            }
        }

        /**
         * A removal costs a strike even though it is a content action.
         *
         * <p>This is the case a real defect got wrong: {@code EnforcementService} gated strike issuance on
         * {@code isAccountAction()} instead of on the weight, so a removal declared a weight of 1 and issued
         * nothing. The ladder said a removal costs a strike, the enforcement disagreed, and a repeat
         * offender's history stayed silently clean.
         */
        @Test
        void aContentRemovalCostsAStrikeDespiteBeingAContentAction() {
            assertThat(Action.CONTENT_REMOVAL.isContentAction()).isTrue();
            assertThat(Action.CONTENT_REMOVAL.defaultStrikeWeight(3))
                    .as("gating strike issuance on isAccountAction() would skip this")
                    .isPositive();
        }

        @Test
        void aWarningCostsExactlyOne() {
            for (int severity = 1; severity <= 5; severity++) {
                assertThat(Action.WARNING.defaultStrikeWeight(severity)).isEqualTo(1);
            }
        }

        /** Severity scales the middle rungs, and the scaling is monotonic and bounded. */
        @Test
        void severityScalesTheMiddleRungsMonotonically() {
            assertThat(Action.FEATURE_RESTRICTION.defaultStrikeWeight(1)).isEqualTo(1);
            assertThat(Action.FEATURE_RESTRICTION.defaultStrikeWeight(5)).isEqualTo(2);
            for (int severity = 2; severity <= 5; severity++) {
                assertThat(Action.FEATURE_RESTRICTION.defaultStrikeWeight(severity))
                        .isGreaterThanOrEqualTo(
                                Action.FEATURE_RESTRICTION.defaultStrikeWeight(severity - 1));
            }

            assertThat(Action.TEMPORARY_SUSPENSION.defaultStrikeWeight(1)).isEqualTo(2);
            assertThat(Action.TEMPORARY_SUSPENSION.defaultStrikeWeight(5)).isEqualTo(3);
            for (int severity = 2; severity <= 5; severity++) {
                assertThat(Action.TEMPORARY_SUSPENSION.defaultStrikeWeight(severity))
                        .isGreaterThanOrEqualTo(
                                Action.TEMPORARY_SUSPENSION.defaultStrikeWeight(severity - 1));
            }
        }

        /** A suspension always costs at least as much as a feature restriction at the same severity. */
        @Test
        void aSuspensionAlwaysCostsAtLeastAsMuchAsARestriction() {
            for (int severity = 1; severity <= 5; severity++) {
                assertThat(Action.TEMPORARY_SUSPENSION.defaultStrikeWeight(severity))
                        .as("severity %d", severity)
                        .isGreaterThan(Action.FEATURE_RESTRICTION.defaultStrikeWeight(severity));
            }
        }

        @Test
        void theTopOfTheLadderCostsTheMaximum() {
            assertThat(Action.PERMANENT_BAN.defaultStrikeWeight(1)).isEqualTo(4);
            assertThat(Action.CLUSTER_ENFORCEMENT.defaultStrikeWeight(1)).isEqualTo(4);
        }

        /**
         * Severity outside 1..5 cannot happen and must not produce a weight outside the ladder if it does.
         * Written as a boundary test because the middle rungs use arithmetic on severity, which is where an
         * unclamped input would escape.
         */
        @Test
        void clampsAnOutOfRangeSeverity() {
            for (Action action : Action.values()) {
                assertThat(action.defaultStrikeWeight(-99))
                        .as("%s at a negative severity", action)
                        .isBetween(0, 4);
                assertThat(action.defaultStrikeWeight(999))
                        .as("%s at an absurd severity", action)
                        .isBetween(0, 4);
            }
        }
    }

    @Nested
    @DisplayName("the ladder as a whole")
    class Shape {

        /**
         * Ordered least to most severe, and the order is load-bearing: {@code ordinal()} is what makes "most
         * enforcement should be at the low end" a measurable claim rather than a sentiment.
         */
        @Test
        void isDeclaredFromLeastToMostSevere() {
            assertThat(Action.NO_ACTION.ordinal()).isLessThan(Action.EDUCATIONAL_NOTICE.ordinal());
            assertThat(Action.EDUCATIONAL_NOTICE.ordinal())
                    .isLessThan(Action.CONTENT_REMOVAL.ordinal());
            assertThat(Action.CONTENT_REMOVAL.ordinal()).isLessThan(Action.WARNING.ordinal());
            assertThat(Action.WARNING.ordinal()).isLessThan(Action.FEATURE_RESTRICTION.ordinal());
            assertThat(Action.FEATURE_RESTRICTION.ordinal())
                    .isLessThan(Action.TEMPORARY_SUSPENSION.ordinal());
            assertThat(Action.TEMPORARY_SUSPENSION.ordinal())
                    .isLessThan(Action.PERMANENT_BAN.ordinal());
        }

        /**
         * There are enough low rungs to make the ladder usable.
         *
         * <p>A system whose only tools are "nothing" and "ban" will use "nothing" almost always, which reads
         * to a reporter as not caring. Asserted as a count so that removing the low rungs is a failing test
         * rather than a quiet regression in what reviewers can actually do.
         */
        @Test
        void hasMoreZeroStrikeRungsThanMaximumOnes() {
            long free = 0;
            long maximum = 0;
            for (Action action : Action.values()) {
                int weight = action.defaultStrikeWeight(3);
                if (weight == 0) {
                    free++;
                } else if (weight == 4) {
                    maximum++;
                }
            }
            assertThat(free).isGreaterThan(maximum);
        }
    }
}
