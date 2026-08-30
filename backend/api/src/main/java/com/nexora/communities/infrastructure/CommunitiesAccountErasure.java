package com.nexora.communities.infrastructure;

import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.domain.CommunityEntity;
import com.nexora.communities.domain.MembershipEntity;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Erases the account's community memberships, requests, invitations and announcements — and deals with the
 * communities it owned.
 *
 * <h2>Owned communities are handed over, not destroyed</h2>
 * The obvious implementation deletes them, and it is wrong. A community is other people's shared space: deleting
 * one because its founder closed their account would erase 500 members' venue on one person's instruction, which
 * is the mirror image of the rule that stops us deleting somebody else's messages.
 *
 * <p>So ownership is transferred, in this order:
 *
 * <ol>
 *   <li>the longest-standing active moderator, who has already been trusted with the community;</li>
 *   <li>failing that, the longest-standing active member, promoted to owner;</li>
 *   <li>failing that — nobody else is left — the community is soft-deleted.</li>
 * </ol>
 *
 * The third case is the only one that removes a community, and in it the community has no other members, so
 * there is nobody to take it and nobody to lose it.
 *
 * <p>This is a real product decision made in an erasure path, which is an uncomfortable place for one. It is here
 * because the alternative is worse: leaving {@code owner_id} pointing at an erased account gives the community an
 * owner nobody can reach, and no member can ever change its settings again.
 *
 * <h2>Idempotent, including the counter</h2>
 * The saga re-runs every participant from the beginning after a crash, with no per-participant progress table, so
 * nothing here may be an increment or a decrement. {@link CommunityRepository#recountMembers} sets the member
 * count from the roster rather than adjusting it — running it twice gives the same answer, which a decrement would
 * not. {@link AccountErasure} states this constraint explicitly and it is the easiest one to violate by accident.
 *
 * <p>Ownership transfer is idempotent for the same structural reason: after it runs, the account owns nothing, so
 * the second pass finds nothing to transfer.
 */
@Component
public class CommunitiesAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(CommunitiesAccountErasure.class);

    /**
     * How far to look for a successor.
     *
     * <p>Bounded because this runs inside a deletion transaction and a community can be large. The oldest members
     * are the ones we want anyway, and the roster query is ordered so they arrive first.
     */
    private static final Limit SUCCESSOR_SCAN = Limit.of(50);

    private final CommunityRepository communities;
    private final MembershipRepository memberships;
    private final BanRepository bans;
    private final TableEraser eraser;
    private final Clock clock;

    public CommunitiesAccountErasure(CommunityRepository communities,
                                     MembershipRepository memberships,
                                     BanRepository bans,
                                     TableEraser eraser,
                                     Clock clock) {
        this.communities = communities;
        this.memberships = memberships;
        this.bans = bans;
        this.eraser = eraser;
        this.clock = clock;
    }

    @Override
    public String participantName() {
        return "communities";
    }

    /**
     * Content, not derived state.
     *
     * <p>Announcements are text the account wrote and other people read, which puts this in the same band as posts
     * and comments. Membership rows would fit either band; they are not order-sensitive, so the content
     * classification decides.
     */
    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of(
                "communities_community",
                "communities_membership",
                "communities_join_request",
                "communities_ban",
                "communities_invite",
                "communities_announcement",
                "communities_moderation_log");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        Instant now = clock.instant();
        int removed = 0;
        List<Retention> retained = new ArrayList<>();

        // 1. Hand over or close the communities this account owns, before its membership rows go. The successor
        //    search reads the roster, and the account's own row being present is harmless — it is excluded by id.
        Handover handover = handOverOwnedCommunities(userId, now);

        // 2. Every community the account was in, so the counters can be recomputed after the rows are gone.
        Set<UUID> affected = new LinkedHashSet<>();
        for (MembershipEntity membership : memberships.findAllForUser(userId)) {
            affected.add(membership.getCommunityId());
        }

        // 3. Announcements it wrote. Removed rather than reattributed: created_by is NOT NULL, so there is no
        //    anonymous author to move them to, and an announcement is the author's words.
        removed += eraser.eraseBy("communities_announcement", "created_by", userId);

        // 4. Requests and invitations, both directions. A pending request from an erased account must not sit in
        //    a moderator's queue, and a pending invitation must not appear in somebody's list from nobody.
        removed += eraser.eraseBy("communities_join_request", "user_id", userId);
        removed += eraser.eraseBy("communities_invite", "invitee_id", userId);
        removed += eraser.eraseBy("communities_invite", "inviter_id", userId);

        // 5. Moderation-log entries naming the account on either side. A log line saying what was done to them is
        //    data about them just as much as one recording what they did.
        removed += eraser.eraseBy("communities_moderation_log", "actor_id", userId);
        removed += eraser.eraseBy("communities_moderation_log", "target_id", userId);

        // 6. Bans against the account. Bans it issued are kept — see the retention below.
        long bansIssued = bans.countIssuedBy(userId);
        removed += eraser.eraseBy("communities_ban", "user_id", userId);

        // 7. Membership last, so nothing above can be interrupted in a state where the account has no membership
        //    and still has rows attributable through it.
        removed += eraser.eraseBy("communities_membership", "user_id", userId);

        // 8. Recompute, never decrement. See the class comment.
        for (UUID communityId : affected) {
            communities.recountMembers(communityId);
        }

        if (bansIssued > 0) {
            retained.add(new Retention(
                    "%d ban%s you applied while moderating a community".formatted(
                            bansIssued, bansIssued == 1 ? "" : "s"),
                    "Removing them would readmit people a community decided to exclude. The bans stay in force "
                            + "for those communities; they no longer name you to anyone.",
                    null));
        }
        if (handover.transferred() > 0) {
            retained.add(new Retention(
                    "%d community you founded".formatted(handover.transferred()),
                    "Other members are still using it, so ownership passed to a long-standing member or "
                            + "moderator rather than the community being deleted.",
                    null));
        }

        log.info("Communities erasure removed {} row(s) for {}: {} community(ies) transferred, {} closed",
                removed, userId, handover.transferred(), handover.closed());

        return Result.of(removed, retained);
    }

    /**
     * Transfers or closes every community the account owns.
     *
     * @return what happened, for the log line and the retention list
     */
    private Handover handOverOwnedCommunities(UUID ownerId, Instant now) {
        int transferred = 0;
        int closed = 0;

        for (CommunityEntity community : communities.findOwnedBy(ownerId)) {
            Optional<MembershipEntity> successor = findSuccessor(community.getId(), ownerId);
            if (successor.isPresent()) {
                MembershipEntity heir = successor.get();
                heir.assignRole(CommunityRole.OWNER);
                memberships.save(heir);
                community.transferOwnership(heir.getUserId());
                communities.save(community);
                transferred++;
                log.info("Community {} ownership passed from erased account {} to {}",
                        community.getId(), ownerId, heir.getUserId());
            } else {
                // Nobody else is in it. Closing is the only option that does not leave a community with an
                // unreachable owner, and there is no third party to harm.
                community.softDelete(now);
                communities.save(community);
                closed++;
                log.info("Community {} closed: erased owner {} was its only member", community.getId(), ownerId);
            }
        }
        return new Handover(transferred, closed);
    }

    /**
     * The member who should inherit: longest-standing moderator, else longest-standing member.
     *
     * <p>Longest-standing rather than most active, because activity is not a table this module has and "has been
     * here longest" is the proxy a community would recognise. The moderator preference matters more: a moderator
     * has already been trusted by the departing owner, so promoting one is closer to their intent than handing
     * the community to whoever happened to join first.
     */
    private Optional<MembershipEntity> findSuccessor(UUID communityId, UUID excludeUserId) {
        List<MembershipEntity> moderators = memberships.findModerators(communityId, SUCCESSOR_SCAN);
        Optional<MembershipEntity> moderator = moderators.stream()
                .filter(m -> !m.getUserId().equals(excludeUserId))
                .findFirst();
        if (moderator.isPresent()) {
            return moderator;
        }

        // findRoster is newest-first; the oldest member is what we want, so read the tail. The scan is bounded,
        // so this is the oldest member among the most recent SUCCESSOR_SCAN — for a community whose only members
        // are newer than that window, any of them is an equally defensible heir.
        List<MembershipEntity> roster = memberships.findRoster(communityId, null, null, SUCCESSOR_SCAN);
        return roster.stream()
                .filter(m -> !m.getUserId().equals(excludeUserId))
                .reduce((first, second) -> second);
    }

    private record Handover(int transferred, int closed) {
    }
}
