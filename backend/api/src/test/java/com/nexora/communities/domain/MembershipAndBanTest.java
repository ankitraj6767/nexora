package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityRole;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link MembershipEntity} and {@link BanEntity}: the two rows that decide who is inside a community.
 *
 * <p>Both carry a distinction the API cannot show directly. A membership row separates "left" from "was
 * removed", which only a moderator reading the next case ever sees. A ban row separates "exists" from "is in
 * force", and the difference is a timestamp — so a caller that treats the row's existence as the answer gets
 * it right for every indefinite ban and wrong for every expired one, which is the failure that survives
 * testing.
 */
class MembershipAndBanTest {

    private static final Instant NOW = Instant.parse("2026-08-29T12:00:00Z");
    private static final UUID COMMUNITY = UUID.randomUUID();
    private static final UUID USER = UUID.randomUUID();
    private static final UUID MODERATOR = UUID.randomUUID();

    @Nested
    @DisplayName("membership: leaving and being removed are different facts")
    class Membership {

        @Test
        void founderIsAnActiveOwner() {
            MembershipEntity owner = MembershipEntity.owner(COMMUNITY, USER, NOW);

            assertThat(owner.isActive()).isTrue();
            assertThat(owner.getCommunityRole()).isEqualTo(CommunityRole.OWNER);
            assertThat(owner.canModerate()).isTrue();
            assertThat(owner.canAdminister()).isTrue();
        }

        @Test
        void leavingAndRemovalAreDistinguishable() {
            MembershipEntity left = MembershipEntity.member(COMMUNITY, USER, NOW);
            MembershipEntity removed = MembershipEntity.member(COMMUNITY, USER, NOW);

            left.leave(NOW);
            removed.remove(NOW);

            assertThat(left.getStatus()).isEqualTo(MembershipEntity.Status.LEFT);
            assertThat(removed.getStatus()).isEqualTo(MembershipEntity.Status.REMOVED);
            assertThat(left.isActive()).isFalse();
            assertThat(removed.isActive()).isFalse();
        }

        /**
         * Neither departed state grants moderation, whatever the role was.
         *
         * <p>The trap this guards: {@code canModerate} reading only the role would let a removed moderator
         * keep acting, because the row is retained rather than deleted.
         */
        @Test
        void aRemovedModeratorCanNoLongerModerate() {
            MembershipEntity moderator = MembershipEntity.member(COMMUNITY, USER, NOW);
            moderator.assignRole(CommunityRole.MODERATOR);
            assertThat(moderator.canModerate()).isTrue();

            moderator.remove(NOW);

            assertThat(moderator.canModerate()).isFalse();
        }

        /**
         * Rejoining moves {@code joinedAt} forward and drops the old role.
         *
         * <p>The timestamp matters for a content read bounded below by it — nothing reads that bound today,
         * because community posts are not wired, which is exactly why it is worth pinning before something
         * relies on it. The role reset matters immediately: a moderator removed for cause must not regain
         * authority by rejoining.
         */
        @Test
        void rejoiningResetsTheRoleAndAdvancesJoinedAt() {
            MembershipEntity member = MembershipEntity.member(COMMUNITY, USER, NOW);
            member.assignRole(CommunityRole.MODERATOR);
            member.remove(NOW);

            Instant later = NOW.plusSeconds(86_400);
            member.rejoin(later, null);

            assertThat(member.isActive()).isTrue();
            assertThat(member.getLeftAt()).isNull();
            assertThat(member.getJoinedAt()).isEqualTo(later);
            assertThat(member.getCommunityRole())
                    .as("a returning ex-moderator has to be re-appointed deliberately")
                    .isEqualTo(CommunityRole.MEMBER);
        }

        @Test
        void anInvitedMemberRecordsWhoInvitedThem() {
            MembershipEntity invited = MembershipEntity.invited(COMMUNITY, USER, MODERATOR, NOW);

            assertThat(invited.getInvitedBy()).isEqualTo(MODERATOR);
            assertThat(invited.getCommunityRole()).isEqualTo(CommunityRole.MEMBER);
        }

        /** The composite key is the pair, matching {@code communities_membership_pkey}. */
        @Test
        void keyEqualityIsByBothColumns() {
            MembershipEntity.Key a = new MembershipEntity.Key(COMMUNITY, USER);
            MembershipEntity.Key b = new MembershipEntity.Key(COMMUNITY, USER);
            MembershipEntity.Key different = new MembershipEntity.Key(COMMUNITY, UUID.randomUUID());

            assertThat(a).isEqualTo(b).hasSameHashCodeAs(b);
            assertThat(a).isNotEqualTo(different);
        }
    }

    @Nested
    @DisplayName("bans: a row is not the same as a ban in force")
    class Bans {

        /**
         * The reason {@code isActive(Instant)} exists at all.
         *
         * <p>An index predicate must be {@code IMMUTABLE} and {@code now()} is not, so
         * {@code communities_ban_active_idx} indexes {@code expires_at} and the expiry is evaluated at query
         * time. A caller that read the row and stopped would treat a lapsed ban as a ban.
         */
        @Test
        void anExpiredBanIsNotActive() {
            BanEntity ban = BanEntity.of(COMMUNITY, USER, "spam", MODERATOR, NOW.minusSeconds(7200),
                    NOW.minusSeconds(3600));

            assertThat(ban.isActive(NOW)).isFalse();
        }

        @Test
        void aFutureExpiryIsActive() {
            BanEntity ban = BanEntity.of(COMMUNITY, USER, "spam", MODERATOR, NOW, NOW.plusSeconds(3600));

            assertThat(ban.isActive(NOW)).isTrue();
        }

        /** Null expiry means indefinite, which is the strongest form and must never read as lapsed. */
        @Test
        void aNullExpiryIsIndefinite() {
            BanEntity ban = BanEntity.of(COMMUNITY, USER, null, MODERATOR, NOW, null);

            assertThat(ban.isActive(NOW)).isTrue();
            assertThat(ban.isActive(NOW.plusSeconds(315_360_000))).isTrue();
        }

        /**
         * The boundary is exclusive: a ban expiring exactly now is over.
         *
         * <p>Either answer is defensible for one instant; what matters is that the entity and the repository
         * query agree, and both use {@code expires_at > now}.
         */
        @Test
        void expiryIsExclusiveAtTheBoundary() {
            BanEntity ban = BanEntity.of(COMMUNITY, USER, null, MODERATOR, NOW.minusSeconds(60), NOW);

            assertThat(ban.isActive(NOW)).isFalse();
        }

        /**
         * Renewing updates in place rather than inserting.
         *
         * <p>The primary key is the pair, so a second row is impossible; keeping one row per pair also gives
         * the moderation log something stable to point at.
         */
        @Test
        void renewReplacesTheTermsAndTheActor() {
            BanEntity ban = BanEntity.of(COMMUNITY, USER, "first", MODERATOR, NOW.minusSeconds(7200),
                    NOW.minusSeconds(3600));
            assertThat(ban.isActive(NOW)).isFalse();

            UUID secondModerator = UUID.randomUUID();
            ban.renew("second", secondModerator, NOW, null);

            assertThat(ban.isActive(NOW)).isTrue();
            assertThat(ban.getReason()).isEqualTo("second");
            assertThat(ban.getBannedBy()).isEqualTo(secondModerator);
            assertThat(ban.getExpiresAt()).isNull();
        }

        /** The reason is moderator-written text about a person and must not reach a log line. */
        @Test
        void toStringOmitsTheReason() {
            BanEntity ban = BanEntity.of(COMMUNITY, USER, "harassing another member", MODERATOR, NOW, null);

            assertThat(ban.toString()).doesNotContain("harassing another member");
        }
    }

    @Nested
    @DisplayName("invitations: a decline is permanent")
    class Invitations {

        @Test
        void startsPending() {
            InviteEntity invite = InviteEntity.pending(UUID.randomUUID(), COMMUNITY, MODERATOR, USER, NOW);

            assertThat(invite.isPending()).isTrue();
            assertThat(invite.isDeclined()).isFalse();
        }

        @Test
        void decliningIsTerminalAndRecorded() {
            InviteEntity invite = InviteEntity.pending(UUID.randomUUID(), COMMUNITY, MODERATOR, USER, NOW);

            invite.decline(NOW);

            assertThat(invite.isDeclined()).isTrue();
            assertThat(invite.isPending()).isFalse();
            assertThat(invite.getDecidedAt()).isEqualTo(NOW);
        }

        /**
         * Re-issuing clears the decision and re-opens the invitation.
         *
         * <p>Legal only from {@code EXPIRED} or {@code ACCEPTED}, and that check lives in
         * {@code InviteService} rather than here — putting it in both places means they can disagree, and the
         * one that disagrees silently would be the one that defeats the permanence of a decline.
         */
        @Test
        void reissueReopensAndReattributes() {
            InviteEntity invite = InviteEntity.pending(UUID.randomUUID(), COMMUNITY, MODERATOR, USER, NOW);
            invite.expire(NOW);

            UUID newInviter = UUID.randomUUID();
            Instant later = NOW.plusSeconds(600);
            invite.reissue(newInviter, later);

            assertThat(invite.isPending()).isTrue();
            assertThat(invite.getInviterId()).isEqualTo(newInviter);
            assertThat(invite.getDecidedAt()).isNull();
            assertThat(invite.getCreatedAt()).isEqualTo(later);
        }
    }

    @Nested
    @DisplayName("join requests")
    class JoinRequests {

        @Test
        void approvalRecordsTheDecider() {
            JoinRequestEntity request = JoinRequestEntity.pending(UUID.randomUUID(), COMMUNITY, USER,
                    "please", NOW);

            request.approve(MODERATOR, NOW);

            assertThat(request.isPending()).isFalse();
            assertThat(request.getState()).isEqualTo(JoinRequestEntity.State.APPROVED);
            assertThat(request.getDecidedBy()).isEqualTo(MODERATOR);
        }

        /**
         * A withdrawal is attributed to the applicant, not left null.
         *
         * <p>"Who decided this" having an answer for every non-pending row is what stops the moderation log
         * needing a special case — a cancellation is a decision, made by the other party.
         */
        @Test
        void cancellationIsAttributedToTheApplicant() {
            JoinRequestEntity request = JoinRequestEntity.pending(UUID.randomUUID(), COMMUNITY, USER,
                    null, NOW);

            request.cancel(NOW);

            assertThat(request.getState()).isEqualTo(JoinRequestEntity.State.CANCELLED);
            assertThat(request.getDecidedBy()).isEqualTo(USER);
        }

        /** The applicant's message is user-supplied text and must not reach a log line. */
        @Test
        void toStringOmitsTheMessage() {
            JoinRequestEntity request = JoinRequestEntity.pending(UUID.randomUUID(), COMMUNITY, USER,
                    "I run the local running club", NOW);

            assertThat(request.toString()).doesNotContain("I run the local running club");
        }
    }
}
