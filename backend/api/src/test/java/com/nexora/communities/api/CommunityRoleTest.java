package com.nexora.communities.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link CommunityRole}: the ranking that stops a moderator acting on a peer.
 *
 * <h2>Why the ranking is the part worth testing</h2>
 * {@code MembershipService} refuses a removal or a ban by comparing ranks —
 * {@code actor.outranks(target)} — rather than with a pair of if-statements. That choice is what makes the
 * rule survive a fourth role being added later, and it is also what makes it worth pinning: if
 * {@link CommunityRole#outranks} ever became {@code >=} instead of {@code >}, two moderators could remove each
 * other and whoever tapped first would own the community.
 *
 * <p>{@code smoke-communities.sh} asserts the {@code 403} for one pair of roles. It cannot enumerate the
 * matrix, and the interesting cell is the diagonal — a role acting on its own kind — which is exactly the
 * case a hand-written check gets wrong.
 */
class CommunityRoleTest {

    @Nested
    @DisplayName("no role outranks itself")
    class Diagonal {

        /**
         * The assertion the whole ranking exists for.
         *
         * <p>A moderator who outranked a moderator could evict every co-moderator, including everybody able
         * to undo it. Same rule, same reason, as group-chat administration.
         */
        @ParameterizedTest
        @EnumSource(CommunityRole.class)
        void aRoleNeverOutranksItself(CommunityRole role) {
            assertThat(role.outranks(role)).isFalse();
        }
    }

    @Nested
    @DisplayName("the ladder is strict and total")
    class Ladder {

        @Test
        void ownerOutranksBoth() {
            assertThat(CommunityRole.OWNER.outranks(CommunityRole.MODERATOR)).isTrue();
            assertThat(CommunityRole.OWNER.outranks(CommunityRole.MEMBER)).isTrue();
        }

        @Test
        void moderatorOutranksOnlyMember() {
            assertThat(CommunityRole.MODERATOR.outranks(CommunityRole.MEMBER)).isTrue();
            assertThat(CommunityRole.MODERATOR.outranks(CommunityRole.OWNER)).isFalse();
        }

        @Test
        void memberOutranksNobody() {
            assertThat(CommunityRole.MEMBER.outranks(CommunityRole.MEMBER)).isFalse();
            assertThat(CommunityRole.MEMBER.outranks(CommunityRole.MODERATOR)).isFalse();
            assertThat(CommunityRole.MEMBER.outranks(CommunityRole.OWNER)).isFalse();
        }

        /** Antisymmetry: two distinct roles cannot both outrank each other. */
        @ParameterizedTest
        @EnumSource(CommunityRole.class)
        void isAntisymmetric(CommunityRole role) {
            for (CommunityRole other : CommunityRole.values()) {
                if (role != other && role.outranks(other)) {
                    assertThat(other.outranks(role)).isFalse();
                }
            }
        }

        /**
         * A null target does not outrank and does not throw.
         *
         * <p>Reached when a caller has already lost a race — the target left between the load and the check.
         * Returning false denies the action, which is the safe direction; throwing would turn a lost race into
         * a 500 on a moderation path.
         */
        @ParameterizedTest
        @EnumSource(CommunityRole.class)
        void toleratesANullTarget(CommunityRole role) {
            assertThat(role.outranks(null)).isFalse();
        }
    }

    @Nested
    @DisplayName("capability predicates")
    class Capabilities {

        @Test
        void moderationIsHeldByModeratorAndOwner() {
            assertThat(CommunityRole.MEMBER.canModerate()).isFalse();
            assertThat(CommunityRole.MODERATOR.canModerate()).isTrue();
            assertThat(CommunityRole.OWNER.canModerate()).isTrue();
        }

        /**
         * Administration is the owner's alone.
         *
         * <p>A moderator who could administer could change the community's visibility, which would let them
         * make a private community public — a disclosure decision that belongs to the person who created it.
         */
        @Test
        void administrationIsTheOwnersAlone() {
            assertThat(CommunityRole.MEMBER.canAdminister()).isFalse();
            assertThat(CommunityRole.MODERATOR.canAdminister()).isFalse();
            assertThat(CommunityRole.OWNER.canAdminister()).isTrue();
        }

        /** Administering implies moderating. A role that could do the greater and not the lesser is a bug. */
        @ParameterizedTest
        @EnumSource(CommunityRole.class)
        void administrationImpliesModeration(CommunityRole role) {
            if (role.canAdminister()) {
                assertThat(role.canModerate()).isTrue();
            }
        }

        /** Anything that can moderate must outrank a plain member, or it cannot act on one. */
        @ParameterizedTest
        @EnumSource(CommunityRole.class)
        void moderationImpliesOutrankingAMember(CommunityRole role) {
            if (role.canModerate()) {
                assertThat(role.outranks(CommunityRole.MEMBER)).isTrue();
            }
        }
    }

    @Nested
    @DisplayName("the catalogue matches the database")
    class Catalogue {

        /**
         * Exactly three, matching {@code communities_membership_role_valid}.
         *
         * <p>Note this is three and not the four ("owner/admin/mod/member") that an earlier draft of
         * {@code FEATURE_MATRIX.md} claimed. The migration is the authority and it has three; the document has
         * been corrected rather than the enum.
         */
        @Test
        void hasExactlyThreeValues() {
            assertThat(CommunityRole.values())
                    .containsExactly(CommunityRole.MEMBER, CommunityRole.MODERATOR, CommunityRole.OWNER);
        }

        @ParameterizedTest
        @EnumSource(CommunityRole.class)
        void parseRoundTrips(CommunityRole role) {
            assertThat(CommunityRole.parse(role.name())).contains(role);
        }

        @Test
        void parseRejectsUnknownWithoutThrowing() {
            assertThat(CommunityRole.parse("ADMIN")).isEmpty();
            assertThat(CommunityRole.parse(null)).isEmpty();
        }
    }
}
