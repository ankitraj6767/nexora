package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityMemberView;
import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.CommunityEvents;
import com.nexora.communities.api.CommunityView;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.JoinRequestRepository;
import com.nexora.communities.infrastructure.InviteRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.PageRequest;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Joining, leaving, the roster, community roles and bans.
 *
 * <h2>Joining is one action with two outcomes</h2>
 * {@link #join} either grants membership or files a request, depending on the community's
 * {@code approvalRequired}. One endpoint rather than two, because a client cannot reliably know which it needs:
 * the setting can change between rendering the button and pressing it, and a client that guessed wrong would
 * either fail or silently do the other thing. The response says which happened.
 *
 * <h2>The owner cannot leave, and that is not an oversight</h2>
 * Leaving would strand the community with an {@code owner_id} nobody can act as, so no member could ever change
 * its settings again. The owner transfers ownership first, or closes the community. Both are deliberate acts, and
 * refusing here with a field-level explanation is better than either silently promoting somebody or silently
 * closing a community somebody is still using.
 */
@Service
public class MembershipService {

    private static final Logger log = LoggerFactory.getLogger(MembershipService.class);

    /** Roster page ceiling, independent of the caller's requested limit. */
    private static final int ROSTER_PAGE_MAX = 50;

    /** Moderators notified about one join request. Also the ceiling published on the event. */
    private static final int MODERATORS_NOTIFIED = 20;

    private static final String ENDPOINT_ROSTER = "communities.roster";

    private final CommunityRepository communities;
    private final MembershipRepository memberships;
    private final JoinRequestRepository joinRequests;
    private final InviteRepository invites;
    private final BanRepository bans;
    private final CommunityAuthority authority;
    private final CommunityProjector projector;
    private final CommunityModerationLog moderationLog;
    private final DomainEventPublisher events;
    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final PrivacyDecisionService privacy;
    private final Clock clock;

    public MembershipService(CommunityRepository communities,
                            MembershipRepository memberships,
                            JoinRequestRepository joinRequests,
                            InviteRepository invites,
                            BanRepository bans,
                            CommunityAuthority authority,
                            CommunityProjector projector,
                            CommunityModerationLog moderationLog,
                            DomainEventPublisher events,
                            SignedCursor cursors,
                            NexoraProperties properties,
                            PrivacyDecisionService privacy,
                            Clock clock) {
        this.communities = communities;
        this.memberships = memberships;
        this.joinRequests = joinRequests;
        this.invites = invites;
        this.bans = bans;
        this.authority = authority;
        this.projector = projector;
        this.moderationLog = moderationLog;
        this.events = events;
        this.cursors = cursors;
        this.limits = properties.limits();
        this.privacy = privacy;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ join and leave

    /**
     * Joins a community, or files a request to.
     *
     * @param message optional note to the moderators, used only when the community requires approval
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND} for a private community, {@code FORBIDDEN} when
     *         banned, {@code ALREADY_MEMBER} when already in, {@code REQUEST_ALREADY_PENDING} when a request is
     *         already waiting
     */
    @Transactional
    public JoinOutcome join(NexoraPrincipal actor, UUID communityId, String message) {
        UUID userId = actor.userId();
        CommunityAuthority.Resolved resolved = authority.resolve(actor, communityId);
        CommunityEntity community = resolved.community();

        if (resolved.isMember()) {
            throw NexoraException.conflict(ErrorCode.ALREADY_MEMBER);
        }
        authority.refuseIfBanned(communityId, userId);

        if (community.isQuarantinedAt(clock.instant())) {
            // A quarantined community stops taking new members. Quarantine exists to halt growth while it is
            // reviewed, and letting people continue to join would make it a label rather than a measure.
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }

        Instant now = clock.instant();

        if (community.isApprovalRequired()) {
            JoinRequestEntity request = fileRequest(community, userId, message, now);
            return JoinOutcome.requested(request.getId());
        }

        admit(community, userId, null, now, CommunityEvents.MemberJoined.Via.OPEN);
        log.info("{} joined community {}", userId, communityId);
        return JoinOutcome.joined(projector.project(actor, authority.resolve(actor, communityId)));
    }

    /**
     * Leaves a community.
     *
     * @throws NexoraException {@code FORBIDDEN} for a non-member, {@code UNPROCESSABLE} for the owner
     */
    @Transactional
    public void leave(NexoraPrincipal actor, UUID communityId) {
        CommunityAuthority.Resolved resolved = authority.requireMember(actor, communityId);
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId());
        authority.requireUnchangedMembership(resolved.membership(), locked);

        if (resolved.membership().getCommunityRole() == CommunityRole.OWNER) {
            throw NexoraException.validation("ownership", "TRANSFER_FIRST",
                    "Transfer ownership to another member, or close the community, before leaving.");
        }

        Instant now = clock.instant();
        resolved.membership().leave(now);
        memberships.save(resolved.membership());
        communities.adjustMemberCount(communityId, -1);

        events.publish(new CommunityEvents.MemberLeft(
                Uuid7.generate(), communityId, actor.userId(), null, false, now));
        log.info("{} left community {}", actor.userId(), communityId);
    }

    // ------------------------------------------------------------------ roster

    /**
     * A page of the roster, newest members first.
     *
     * <p>Requires content access, not merely knowing the community exists: a roster is a list of real people, and
     * for a {@code RESTRICTED} community "who is in here" is exactly the thing membership is protecting. A
     * non-member of a restricted community gets {@code 403}, which is honest — they can see the community and
     * they cannot see its members.
     */
    @Transactional(readOnly = true)
    public Page<CommunityMemberView> roster(NexoraPrincipal actor, UUID communityId, Integer limit,
                                            String cursor) {
        CommunityAuthority.Resolved resolved = authority.resolve(actor, communityId);
        resolved.requireContentAccess();

        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), ROSTER_PAGE_MAX);
        UUID viewerId = actor == null || actor.isAnonymous() ? null : actor.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT_ROSTER, communityId);

        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_ROSTER, filterHash);
        boolean moderator = resolved.canModerate();
        CommunityReaderPage.Result<CommunityMemberView> page = CommunityReaderPage.scan(size,
                CommunityReaderPage.boundary(decoded),
                (after, fetch) -> memberships.findRoster(communityId,
                        after == null ? null : after.at(), after == null ? null : after.id(), Limit.of(fetch)),
                rows -> projector.projectMembers(CommunityReaderPage.contextualRows(actor, rows, moderator,
                        MembershipEntity::getUserId, privacy), moderator),
                row -> new CommunityReaderPage.Boundary(row.getJoinedAt(), row.getUserId()),
                view -> new CommunityReaderPage.Boundary(view.joinedAt(), view.userId()));
        CommunityReaderPage.Boundary next = page.next();
        // The aggregate member count is intentionally unchanged. The continuation, unlike the count, is a
        // concrete identity and timestamp, and may only point at a rendered member.
        String nextCursor = next == null ? null : cursors.encode(new Cursor(next.at().toString(), next.id(),
                viewerId, ENDPOINT_ROSTER, filterHash, clock.instant()));
        return Page.of(page.items(), nextCursor, resolved.community().getMemberCount());
    }

    // ------------------------------------------------------------------ roles

    /**
     * Promotes a member to moderator, or demotes one back to member. Owner only.
     *
     * <p>{@code OWNER} cannot be assigned here — {@code CommunityService.transferOwnership} is the only way, and
     * it moves the {@code owner_id} column with it. Allowing it here would produce two rows claiming ownership
     * while the column named one of them, which {@link CommunityAuthority#requireOwner} would then refuse for
     * both.
     */
    @Transactional
    public void assignRole(NexoraPrincipal actor, UUID communityId, UUID memberId,
                           CommunityRole role) {
        CommunityAuthority.Resolved resolved = authority.requireOwner(actor, communityId);

        if (role == CommunityRole.OWNER) {
            throw NexoraException.validation("role", "USE_TRANSFER",
                    "Use the ownership transfer action to make somebody the owner.");
        }
        if (memberId.equals(actor.userId())) {
            // An owner demoting themselves would leave the community with an owner_id pointing at a member row
            // that no longer claims ownership, which requireOwner refuses for everybody.
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }

        MembershipEntity target = memberships.findActive(communityId, memberId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId(), memberId);
        authority.requireUnchangedMembership(resolved.membership(), locked);
        authority.requireUnchangedMembership(target, locked);
        authority.requireCurrentOwnerForMutation(resolved, false);
        target.assignRole(role);
        memberships.save(target);

        moderationLog.record(communityId, actor.userId(), ModerationLogEntity.Action.ROLE_ASSIGNED,
                ModerationLogEntity.TargetType.MEMBER, memberId, role.name());
        log.info("Community {} role {} assigned to {} by {}", communityId, role, memberId,
                actor.userId());
    }

    // ------------------------------------------------------------------ removal and bans

    /**
     * Removes a member without banning them. Moderator or owner.
     *
     * <p>A moderator cannot remove another moderator or the owner. Without that rule two moderators can remove
     * each other and whoever taps first controls the community — and a compromised moderator account could evict
     * everybody able to undo it. Same rule, same reason, as group chat administration.
     *
     * <p>Removal is separate from banning so a community can clear out an inactive or mistaken member without
     * permanently excluding them. Conflating the two makes every removal maximal.
     */
    @Transactional
    public void removeMember(NexoraPrincipal actor, UUID communityId, UUID memberId, String reason) {
        CommunityAuthority.Resolved resolved = authority.requireModerator(actor, communityId);
        MembershipEntity target = requireRemovableTarget(actor, resolved, communityId, memberId);
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId(), memberId);
        authority.requireUnchangedMembership(resolved.membership(), locked);
        authority.requireUnchangedMembership(target, locked);

        Instant now = clock.instant();
        target.remove(now);
        memberships.save(target);
        communities.adjustMemberCount(communityId, -1);

        moderationLog.record(communityId, actor.userId(), ModerationLogEntity.Action.MEMBER_REMOVED,
                ModerationLogEntity.TargetType.MEMBER, memberId, reason);
        events.publish(new CommunityEvents.MemberLeft(
                Uuid7.generate(), communityId, memberId, actor.userId(), false, now));

        log.info("Member {} removed from community {} by {}", memberId, communityId, actor.userId());
    }

    /**
     * Bans an account from a community. Moderator or owner.
     *
     * <p>Removes any current membership in the same transaction. A ban that left the membership intact would be a
     * label with no effect until the person happened to leave, and the moderator would reasonably believe they
     * had acted.
     *
     * <p>Also withdraws any pending join request, so the queue does not keep offering a decision that has already
     * been made.
     *
     * @param expiresAt null for an indefinite ban. A time-boxed ban is the one a moderator should usually reach
     *                  for, but defaulting to one would silently expire bans a moderator meant to be permanent
     */
    @Transactional
    public void ban(NexoraPrincipal actor, UUID communityId, UUID userId, String reason,
                    Instant expiresAt) {
        CommunityAuthority.Resolved resolved = authority.requireModerator(actor, communityId);
        Instant now = clock.instant();

        if (expiresAt != null && !expiresAt.isAfter(now)) {
            throw NexoraException.validation("expiresAt", "IN_THE_PAST",
                    "A ban has to end in the future, or leave it empty for no end date.");
        }
        // Member or not: a moderator in a block with the account does not act on them (see refuseIfBlocked).
        if (!userId.equals(actor.userId())) {
            refuseIfBlocked(actor, userId);
        }

        // Same lock order as join approval: pending request first, then membership/ban changes.
        // If approval committed while we waited, the following membership check sees the admission.
        Optional<JoinRequestEntity> pending = joinRequests.lockPendingPair(communityId, userId);
        // Join decisions take the join lock; invite decisions take the invite lock. The ban takes both in
        // that order, before checking membership, and neither decision acquires the other in reverse.
        invites.lockForInvitee(communityId, userId);
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId(), userId);
        authority.requireUnchangedMembership(resolved.membership(), locked);
        // The live community row also serializes a ban on a target that has no membership or ban row yet.
        authority.requireCurrentModeratorForMutation(actor, communityId);

        // The same protection as removal: a moderator cannot ban a peer or the owner.
        memberships.findActive(communityId, userId).ifPresent(target -> {
            requireRemovableTarget(actor, resolved, communityId, userId);
            authority.requireUnchangedMembership(target, locked);
            target.remove(now);
            memberships.save(target);
            communities.adjustMemberCount(communityId, -1);
        });

        Optional<BanEntity> existing = bans.findAny(communityId, userId);
        if (existing.isPresent()) {
            // Update rather than insert: the primary key is the pair, so a second row is impossible, and keeping
            // one row per pair gives the moderation log something stable to point at.
            existing.get().renew(reason, actor.userId(), now, expiresAt);
            bans.save(existing.get());
        } else {
            bans.save(BanEntity.of(communityId, userId, reason, actor.userId(), now, expiresAt));
        }

        pending.ifPresent(request -> {
            request.deny(actor.userId(), now);
            joinRequests.save(request);
        });

        moderationLog.record(communityId, actor.userId(), ModerationLogEntity.Action.MEMBER_BANNED,
                ModerationLogEntity.TargetType.MEMBER, userId, reason);
        events.publish(new CommunityEvents.MemberLeft(
                Uuid7.generate(), communityId, userId, actor.userId(), true, now));

        log.info("Account {} banned from community {} by {} until {}", userId, communityId,
                actor.userId(), expiresAt);
    }

    /**
     * Lifts a ban. Moderator or owner.
     *
     * <p>Does not restore membership. Rejoining is the person's decision, and re-admitting them silently would
     * put somebody back into a community they may no longer want to be in — and would do it without them ever
     * having been told the ban was lifted.
     */
    @Transactional
    public void unban(NexoraPrincipal actor, UUID communityId, UUID userId) {
        CommunityAuthority.Resolved resolved = authority.requireModerator(actor, communityId);
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId(), userId);
        authority.requireUnchangedMembership(resolved.membership(), locked);
        authority.requireCurrentModeratorForMutation(actor, communityId);
        BanEntity ban = bans.findAny(communityId, userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        bans.delete(ban);

        moderationLog.record(communityId, actor.userId(), ModerationLogEntity.Action.MEMBER_UNBANNED,
                ModerationLogEntity.TargetType.MEMBER, userId, null);
        log.info("Ban on {} in community {} lifted by {}", userId, communityId, actor.userId());
    }

    /** The ban list, including lapsed bans. Moderator or owner. */
    @Transactional(readOnly = true)
    public List<BanView> bans(NexoraPrincipal actor, UUID communityId, Integer limit) {
        authority.requireModerator(actor, communityId);
        int size = Math.min(limit == null || limit <= 0 ? 20 : limit, ROSTER_PAGE_MAX);
        Instant now = clock.instant();
        return bans.findAllForCommunity(communityId, null, null, Limit.of(size)).stream()
                .map(ban -> new BanView(ban.getUserId(), ban.getReason(), ban.getBannedBy(),
                        ban.getCreatedAt(), ban.getExpiresAt(), ban.isActive(now)))
                .toList();
    }

    // ------------------------------------------------------------------ internal, shared with JoinRequestService

    /**
     * Grants membership and publishes the join, or restores a previous membership.
     *
     * <p>Package-private because {@link JoinRequestService} and {@link InviteService} both admit people and must
     * do it identically — the member count, the {@code rejoin} semantics and the event have to move together.
     * Three copies of this is how a community ends up with a member count that disagrees with its roster.
     */
    void admit(CommunityEntity community, UUID userId, UUID inviterId, Instant now,
               CommunityEvents.MemberJoined.Via via) {
        var locked = authority.lockMembershipsForMutation(community.getId(), userId);
        Optional<MembershipEntity> previous = memberships.findAnyStatus(community.getId(), userId);
        if (previous.isPresent()) {
            MembershipEntity row = previous.get();
            authority.requireUnchangedMembership(row, locked);
            if (row.isActive()) {
                throw NexoraException.conflict(ErrorCode.ALREADY_MEMBER);
            }
            row.rejoin(now, inviterId);
            memberships.save(row);
        } else {
            memberships.save(inviterId == null
                    ? MembershipEntity.member(community.getId(), userId, now)
                    : MembershipEntity.invited(community.getId(), userId, inviterId, now));
        }
        // Preserve membership/request/invitation row -> community row lock order. Quarantine wins if
        // it committed before this current check; this entire admission then rolls back.
        memberships.flush();
        authority.requireGrowthOpenForUpdate(community.getId());
        // A ban can win while the target had no membership row to lock. The current community lock
        // serializes that decision; if it is now in force, roll back the newly flushed membership.
        authority.refuseIfBanned(community.getId(), userId);
        communities.adjustMemberCount(community.getId(), 1);

        events.publish(new CommunityEvents.MemberJoined(
                Uuid7.generate(), community.getId(), userId, via.name(), now));
    }

    /**
     * Files a join request and tells the moderators.
     *
     * <p>Package-private for the same reason as {@link #admit}: {@link #join} files one, and the moderator
     * notification has to be identical whichever path created it.
     */
    JoinRequestEntity fileRequest(CommunityEntity community, UUID userId, String message, Instant now) {
        if (joinRequests.findPending(community.getId(), userId).isPresent()) {
            throw NexoraException.conflict(ErrorCode.REQUEST_ALREADY_PENDING);
        }
        String cleaned = message == null ? null : message.trim();
        if (cleaned != null && cleaned.length() > JoinRequestEntity.MESSAGE_MAX) {
            throw NexoraException.validation("message", "TOO_LONG",
                    "Keep it under %d characters.".formatted(JoinRequestEntity.MESSAGE_MAX));
        }

        JoinRequestEntity request = JoinRequestEntity.pending(Uuid7.generate(), community.getId(),
                userId, cleaned == null || cleaned.isEmpty() ? null : cleaned, now);
        joinRequests.save(request);
        joinRequests.flush();
        authority.requireGrowthOpenForUpdate(community.getId());
        authority.refuseIfBanned(community.getId(), userId);

        List<UUID> moderatorIds = memberships
                .findModerators(community.getId(), Limit.of(MODERATORS_NOTIFIED))
                .stream()
                .map(MembershipEntity::getUserId)
                .toList();

        events.publish(new CommunityEvents.JoinRequested(
                Uuid7.generate(), community.getId(), request.getId(), userId, moderatorIds, now));

        log.info("Join request {} filed for community {} by {}, {} moderator(s) notified",
                request.getId(), community.getId(), userId, moderatorIds.size());
        return request;
    }

    /**
     * Resolves the target of a removal or ban, refusing a peer or the owner.
     *
     * <p>An owner may act on a moderator; a moderator may only act on a plain member. Expressed as a rank
     * comparison rather than two if-statements so that adding a role later cannot silently permit a lateral
     * action.
     */
    private MembershipEntity requireRemovableTarget(NexoraPrincipal actor, CommunityAuthority.Resolved actorMembership,
                                                    UUID communityId, UUID memberId) {
        if (memberId.equals(actorMembership.membership().getUserId())) {
            // Leaving is the other endpoint, and it has different consequences for the owner.
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }
        // Before the lookup and the rank check, so a blocked pair gets exactly the answer a missing member gets.
        refuseIfBlocked(actor, memberId);
        MembershipEntity target = memberships.findActive(communityId, memberId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        if (!actorMembership.membership().getCommunityRole().outranks(target.getCommunityRole())) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        return target;
    }

    /**
     * Refuses a removal or ban between a moderator and an account in a block with them, as {@code NOT_FOUND}.
     *
     * <p>{@code PRIVACY_MODEL.md} §4.1, communities row: the blocked pair are absent from each other's member list,
     * a blocked moderator's moderation actions on the other are refused and left to another moderator, and the
     * moderator is not told that a specific member blocked them. So the refusal is the same {@code 404 NOT_FOUND}
     * {@link #requireRemovableTarget} gives for somebody who is not a member — a {@code 403} would confirm both the
     * membership and the block. Either direction, like every other block rule; the question goes through
     * {@code privacy} ({@code communities} does not read the social graph), and the gate fails closed for an unresolved or failed
     * decision. A known suspended, deactivated or banned account can still be removed or banned.
     */
    private void refuseIfBlocked(NexoraPrincipal actor, UUID targetId) {
        PrivacyDecision decision = privacy.canCompleteMutualAction(actor, targetId);
        if (!CommunityReaderPage.managerActionAllowed(decision)) {
            log.info("Moderation action by {} on {} refused: target not reachable", actor.userId(), targetId);
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
    }

    // ------------------------------------------------------------------ results

    /**
     * What {@link #join} did.
     *
     * <p>Two shapes in one record rather than a polymorphic response, so a client always parses the same thing
     * and branches on {@code state}. {@code community} is populated only when membership was granted, and
     * {@code requestId} only when one was filed — a client that reads the wrong one gets null rather than
     * something plausible.
     */
    public record JoinOutcome(String state, CommunityView community, UUID requestId) {

        public static JoinOutcome joined(CommunityView community) {
            return new JoinOutcome("JOINED", community, null);
        }

        public static JoinOutcome requested(UUID requestId) {
            return new JoinOutcome("REQUESTED", null, requestId);
        }
    }

    /**
     * One entry of the ban list.
     *
     * @param active whether the ban is in force now. Present because the list deliberately includes lapsed
     *               bans — a repeat pattern is usually the most relevant thing about somebody
     */
    public record BanView(
            UUID userId,
            String reason,
            UUID bannedBy,
            Instant createdAt,
            Instant expiresAt,
            boolean active
    ) {
    }
}
