package com.nexora.communities.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link CommunityVisibility}: the three predicates that decide how a community is hidden.
 *
 * <h2>Why these three booleans are worth unit-testing</h2>
 * They are the whole of the visibility policy, and the end-to-end suite can only see them through a status
 * code. {@code smoke-communities.sh} asserts that a {@code PRIVATE} community answers {@code 404} and a
 * {@code RESTRICTED} one answers {@code 403} — which is the right thing to assert, and it cannot tell you
 * <em>why</em>. If somebody widened {@link CommunityVisibility#existenceIsSecret()} to include
 * {@code RESTRICTED}, the suite would fail on one assertion and the failure would read as a routing change.
 *
 * <p>More to the point, the three predicates have to disagree with each other in a specific pattern. Every
 * value is discoverable-or-not, content-readable-or-not, and secret-or-not, and only certain combinations are
 * coherent: a community whose existence is secret must not be anonymously discoverable, and one whose content
 * is world-readable must not be secret. Those are invariants over the enum rather than facts about one value,
 * so they are asserted as such below — a fourth visibility added later has to satisfy them or fail here.
 */
class CommunityVisibilityTest {

    @Nested
    @DisplayName("PRIVATE is indistinguishable from absent")
    class Private {

        /**
         * The single most important assertion in this file.
         *
         * <p>A {@code 403} on a private community confirms it exists, and for a private support group or a
         * family community that confirmation is the entire harm — it turns the slug endpoint into an oracle
         * for "is there a community called this". Everything else about privacy is recoverable; a disclosure
         * is not.
         */
        @Test
        void existenceIsSecret() {
            assertThat(CommunityVisibility.PRIVATE.existenceIsSecret()).isTrue();
        }

        @Test
        void isNotAnonymouslyDiscoverable() {
            assertThat(CommunityVisibility.PRIVATE.discoverableAnonymously()).isFalse();
        }

        @Test
        void contentIsNeverReadableWithoutMembership() {
            assertThat(CommunityVisibility.PRIVATE.contentReadableWithoutMembership()).isFalse();
        }
    }

    @Nested
    @DisplayName("RESTRICTED publishes its shell and withholds its contents")
    class Restricted {

        /**
         * The counterpart to the assertion above, and the one people get wrong in the safe-looking direction.
         *
         * <p>Hiding a restricted community behind a {@code 404} feels more private and is worse for the
         * product: the community becomes undiscoverable, so nobody can find its join button, and the honest
         * answer — "this exists, you need to be a member" — is actionable where a {@code 404} is not.
         */
        @Test
        void existenceIsNotSecret() {
            assertThat(CommunityVisibility.RESTRICTED.existenceIsSecret()).isFalse();
        }

        @Test
        void isDiscoverable() {
            assertThat(CommunityVisibility.RESTRICTED.discoverableAnonymously()).isTrue();
        }

        @Test
        void contentRequiresMembership() {
            assertThat(CommunityVisibility.RESTRICTED.contentReadableWithoutMembership()).isFalse();
        }
    }

    @Nested
    @DisplayName("PUBLIC is readable by anyone")
    class Public {

        @Test
        void isDiscoverableAndReadableAndNotSecret() {
            assertThat(CommunityVisibility.PUBLIC.discoverableAnonymously()).isTrue();
            assertThat(CommunityVisibility.PUBLIC.contentReadableWithoutMembership()).isTrue();
            assertThat(CommunityVisibility.PUBLIC.existenceIsSecret()).isFalse();
        }

        /** The only value whose content a signed-out reader can reach. */
        @ParameterizedTest
        @EnumSource(CommunityVisibility.class)
        void isTheOnlyOneWithPubliclyReadableContent(CommunityVisibility visibility) {
            assertThat(visibility.contentReadableWithoutMembership())
                    .isEqualTo(visibility == CommunityVisibility.PUBLIC);
        }
    }

    @Nested
    @DisplayName("invariants that a fourth visibility would have to satisfy")
    class Invariants {

        /**
         * Secret implies undiscoverable.
         *
         * <p>A value that claimed both would be self-contradictory in the worst direction: discovery would
         * list it while every direct read denied its existence, so the list itself would be the leak.
         */
        @ParameterizedTest
        @EnumSource(CommunityVisibility.class)
        void secretExistenceImpliesNotDiscoverable(CommunityVisibility visibility) {
            if (visibility.existenceIsSecret()) {
                assertThat(visibility.discoverableAnonymously()).isFalse();
            }
        }

        /** World-readable content implies the community is not a secret. */
        @ParameterizedTest
        @EnumSource(CommunityVisibility.class)
        void publiclyReadableContentImpliesNotSecret(CommunityVisibility visibility) {
            if (visibility.contentReadableWithoutMembership()) {
                assertThat(visibility.existenceIsSecret()).isFalse();
            }
        }

        /** Readable content implies discoverable: content nobody can find the door to is not readable. */
        @ParameterizedTest
        @EnumSource(CommunityVisibility.class)
        void publiclyReadableContentImpliesDiscoverable(CommunityVisibility visibility) {
            if (visibility.contentReadableWithoutMembership()) {
                assertThat(visibility.discoverableAnonymously()).isTrue();
            }
        }

        /**
         * Exactly three values, matching {@code communities_community_visibility_valid}.
         *
         * <p>The database is the authority. A fourth value added here without the migration produces a
         * constraint violation at insert, which is the correct direction for that mistake to fail — but this
         * assertion makes it fail at build time instead.
         */
        @Test
        void hasExactlyThreeValues() {
            assertThat(CommunityVisibility.values())
                    .containsExactly(CommunityVisibility.PUBLIC,
                            CommunityVisibility.RESTRICTED,
                            CommunityVisibility.PRIVATE);
        }
    }

    @Nested
    @DisplayName("parse never throws")
    class Parse {

        @ParameterizedTest
        @EnumSource(CommunityVisibility.class)
        void roundTrips(CommunityVisibility visibility) {
            assertThat(CommunityVisibility.parse(visibility.name())).contains(visibility);
        }

        @Test
        void isCaseInsensitiveAndTrims() {
            assertThat(CommunityVisibility.parse("  private ")).contains(CommunityVisibility.PRIVATE);
        }

        /**
         * An unknown value is simply not a visibility.
         *
         * <p>Empty rather than an exception, and empty rather than a default. Defaulting an unparseable
         * visibility to {@code PUBLIC} is how a private community becomes public through a typo.
         */
        @Test
        void rejectsUnknownAndBlankWithoutThrowing() {
            assertThat(CommunityVisibility.parse("SEMI_PRIVATE")).isEmpty();
            assertThat(CommunityVisibility.parse("")).isEmpty();
            assertThat(CommunityVisibility.parse(null)).isEmpty();
        }
    }
}
