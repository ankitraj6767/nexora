package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link CommunityEntity}: the transitions the end-to-end suite can only see through a response body.
 *
 * <p>Three of these are properties the smoke suite asserts once and cannot generalise — the private-implies-
 * approval rule, the counter clamp, and slug validity. The counter clamp in particular is unreachable from
 * the API on purpose: it exists for the case where the counter is <em>already</em> wrong, which a test that
 * drives real endpoints cannot produce without corrupting the database first.
 */
class CommunityEntityTest {

    private static final Instant NOW = Instant.parse("2026-08-29T12:00:00Z");

    private static CommunityEntity create(CommunityVisibility visibility, boolean approvalRequired) {
        return CommunityEntity.create(Uuid7.generate(), "smoke-test", "Smoke Test", null,
                visibility, null, UUID.randomUUID(), approvalRequired, false, true, NOW);
    }

    @Nested
    @DisplayName("a private community always reviews who joins")
    class PrivateForcesApproval {

        /**
         * The rule enforced in the factory rather than in the service.
         *
         * <p>An undiscoverable community with an open door is only undiscoverable until one link is shared,
         * and at that point it is a public community nobody can find and nobody is vetting. Forcing it here
         * means no call site can produce that combination — a service-level check would have to be repeated
         * at every future caller.
         */
        @Test
        void createForcesApprovalOnForPrivate() {
            assertThat(create(CommunityVisibility.PRIVATE, false).isApprovalRequired()).isTrue();
        }

        @Test
        void changingToPrivateForcesApprovalOn() {
            CommunityEntity community = create(CommunityVisibility.PUBLIC, false);
            assertThat(community.isApprovalRequired()).isFalse();

            community.changeVisibility(CommunityVisibility.PRIVATE);

            assertThat(community.isApprovalRequired()).isTrue();
        }

        /** The floor holds against a later attempt to lower it. */
        @Test
        void approvalCannotBeTurnedOffWhilePrivate() {
            CommunityEntity community = create(CommunityVisibility.PRIVATE, true);

            community.setApprovalRequired(false);

            assertThat(community.isApprovalRequired()).isTrue();
        }

        /** And is not imposed on the other two, which may legitimately be open. */
        @Test
        void approvalCanBeTurnedOffWhenNotPrivate() {
            CommunityEntity community = create(CommunityVisibility.RESTRICTED, true);

            community.setApprovalRequired(false);

            assertThat(community.isApprovalRequired()).isFalse();
        }

        /** Widening does not silently reopen the door. */
        @Test
        void wideningFromPrivateLeavesApprovalOn() {
            CommunityEntity community = create(CommunityVisibility.PRIVATE, false);

            community.changeVisibility(CommunityVisibility.PUBLIC);

            assertThat(community.isApprovalRequired())
                    .as("an owner who wants an open community turns approval off deliberately")
                    .isTrue();
        }
    }

    @Nested
    @DisplayName("the member counter")
    class MemberCounter {

        /** The founder is counted at creation, so a community is never observed with zero members and one. */
        @Test
        void startsAtOneForTheFounder() {
            assertThat(create(CommunityVisibility.PUBLIC, false).getMemberCount()).isEqualTo(1);
        }

        /**
         * Clamped at zero rather than allowed to go negative.
         *
         * <p>The check constraint would refuse a negative value and abort the transaction, which on a leave
         * path means somebody cannot leave a community because its counter is already wrong. Clamping keeps
         * the user's action working; drift is a reconciliation problem, and trapping a member inside a
         * community is a product failure.
         */
        @Test
        void clampsAtZeroRatherThanGoingNegative() {
            CommunityEntity community = create(CommunityVisibility.PUBLIC, false);

            community.adjustMemberCount(-5);

            assertThat(community.getMemberCount()).isZero();
        }

        @Test
        void addsAndSubtracts() {
            CommunityEntity community = create(CommunityVisibility.PUBLIC, false);

            community.adjustMemberCount(4);
            community.adjustMemberCount(-2);

            assertThat(community.getMemberCount()).isEqualTo(3);
        }

        /** Nothing increments it, and it is reported as zero rather than hidden. */
        @Test
        void postCountIsZeroBecauseCommunityPostsAreNotWired() {
            assertThat(create(CommunityVisibility.PUBLIC, false).getPostCount()).isZero();
        }
    }

    @Nested
    @DisplayName("quarantine is not deletion")
    class Quarantine {

        /**
         * A quarantined community stays readable to its members and leaves discovery.
         *
         * <p>That distinction is the point: quarantine is applied when a community is being amplified to
         * people who did not choose it, and the remedy is to stop the amplification rather than lock out the
         * people already there — who are often the ones reporting it.
         */
        @Test
        void leavesDiscoveryWithoutBeingDeleted() {
            CommunityEntity community = create(CommunityVisibility.PUBLIC, false);
            assertThat(community.isDiscoverable()).isTrue();

            community.quarantine(NOW, UUID.randomUUID());

            assertThat(community.isQuarantined()).isTrue();
            assertThat(community.isDeleted()).isFalse();
            assertThat(community.isDiscoverable()).isFalse();
        }

        @Test
        void liftingRestoresDiscovery() {
            CommunityEntity community = create(CommunityVisibility.PUBLIC, false);
            community.quarantine(NOW, UUID.randomUUID());

            community.liftQuarantine();

            assertThat(community.isQuarantined()).isFalse();
            assertThat(community.getQuarantineCaseId()).isNull();
            assertThat(community.isDiscoverable()).isTrue();
        }

        /** A private community is never discoverable, quarantined or not. */
        @Test
        void privateIsNeverDiscoverable() {
            assertThat(create(CommunityVisibility.PRIVATE, true).isDiscoverable()).isFalse();
        }
    }

    @Nested
    @DisplayName("soft delete")
    class SoftDelete {

        @Test
        void removesItFromDiscovery() {
            CommunityEntity community = create(CommunityVisibility.PUBLIC, false);

            community.softDelete(NOW);

            assertThat(community.isDeleted()).isTrue();
            assertThat(community.isDiscoverable()).isFalse();
        }

        /**
         * Idempotent, so a second close does not move the timestamp.
         *
         * <p>Matters because the moderation log and any reports against the community's content are retained
         * relative to the closure, and a moved timestamp would silently extend or restart that window.
         */
        @Test
        void keepsTheFirstTimestamp() {
            CommunityEntity community = create(CommunityVisibility.PUBLIC, false);
            community.softDelete(NOW);

            community.softDelete(NOW.plusSeconds(3600));

            assertThat(community.getDeletedAt()).isEqualTo(NOW);
        }
    }

    @Nested
    @DisplayName("ownership")
    class Ownership {

        @Test
        void isOwnedByRecognisesTheOwnerAndNobodyElse() {
            UUID ownerId = UUID.randomUUID();
            CommunityEntity community = CommunityEntity.create(Uuid7.generate(), "owned", "Owned", null,
                    CommunityVisibility.PUBLIC, null, ownerId, false, false, true, NOW);

            assertThat(community.isOwnedBy(ownerId)).isTrue();
            assertThat(community.isOwnedBy(UUID.randomUUID())).isFalse();
            assertThat(community.isOwnedBy(null))
                    .as("an anonymous caller owns nothing")
                    .isFalse();
        }

        @Test
        void transferMovesTheColumn() {
            CommunityEntity community = create(CommunityVisibility.PUBLIC, false);
            UUID heir = UUID.randomUUID();

            community.transferOwnership(heir);

            assertThat(community.isOwnedBy(heir)).isTrue();
        }
    }

    @Nested
    @DisplayName("slug handling")
    class Slugs {

        @ParameterizedTest
        @ValueSource(strings = {"abc", "a-b", "a_b", "photography", "delhi-runners-2026", "a1b"})
        void acceptsWellFormedSlugs(String slug) {
            assertThat(CommunityEntity.SLUG_PATTERN.matcher(slug).matches()).isTrue();
        }

        /**
         * Rejects, rather than repairs.
         *
         * <p>Silently rewriting somebody's chosen address means the community ends up at a URL they did not
         * pick and cannot predict. The leading and trailing character rules exist so a slug cannot start or
         * end with punctuation, which is what makes {@code -photography} and {@code photography-} unavailable.
         */
        @ParameterizedTest
        @ValueSource(strings = {
                "ab",                 // too short
                "-leading",           // starts with a hyphen
                "trailing-",          // ends with a hyphen
                "_leading",           // starts with an underscore
                "Has Spaces",         // whitespace
                "UPPER",              // uppercase
                "emoji-\uD83D\uDE00", // non-ascii
                "dots.are.out"        // unsupported punctuation
        })
        void rejectsMalformedSlugs(String slug) {
            assertThat(CommunityEntity.SLUG_PATTERN.matcher(slug).matches()).isFalse();
        }

        @Test
        void normaliseLowercasesAndTrimsWithoutInventingAValue() {
            assertThat(CommunityEntity.normaliseSlug("  Photography  ")).isEqualTo("photography");
            assertThat(CommunityEntity.normaliseSlug(null))
                    .as("null becomes empty, which then fails validation rather than becoming a default")
                    .isEmpty();
        }
    }
}
