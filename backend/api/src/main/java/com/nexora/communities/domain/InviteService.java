package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityEvents;
import com.nexora.communities.api.CommunityInviteView;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.InviteRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacySetting;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.HashMap;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Community invitations.
 *
 * <h2>An invitation is an outbound message, and is bounded like one</h2>
 * "Members may invite" hands every member of a community the ability to put something in a stranger's
 * notification list. Three controls bound that, and each closes a different hole:
 *
 * <ul>
 *   <li>The community's {@code memberInviteEnabled} switch. Off means only moderators may invite.</li>
 *   <li>{@link PrivacySetting#WHO_CAN_MESSAGE}, the recipient's own setting about unsolicited contact.</li>
 *   <li>{@link #MAX_PENDING_PER_INVITER}, a per-member ceiling on outstanding invitations for one community.
 *       Without it a single member can invite indefinitely, one at a time, under every other limit.</li>
 * </ul>
 *
 * <h2>Why {@code WHO_CAN_MESSAGE} and not {@code WHO_CAN_ADD_TO_GROUP}</h2>
 * The group-add gate is the obvious choice and it is wrong, which the smoke suite established by failing:
 * {@link PrivacySetting#WHO_CAN_ADD_TO_GROUP} defaults to {@code FRIENDS}, so gating on it made community
 * invitations <b>dead by default for every account on the platform</b> — a feature that was complete, correct,
 * tested, and reachable only between people who were already friends.
 *
 * <p>The principled reason it is the wrong gate is that the two actions are not comparable. Being added to a
 * group chat is involuntary and immediate: you are in it, and messages arrive. An invitation is an <em>offer</em>
 * — it adds nobody to anything, carries no attacker-authored text, produces exactly one notification, can be
 * declined permanently, and can never be repeated because {@code communities_invite} is unique on
 * (community, invitee).
 *
 * <p>So an invitation is <b>strictly less intrusive than a direct message</b>, and gating something weaker more
 * tightly than a DM is incoherent. {@code WHO_CAN_MESSAGE} is therefore the correct ceiling: a stranger with no
 * graph connection is refused, friends and friends-of-friends are not. The suite asserts both directions, so
 * this stays a decision rather than becoming an accident again.
 *
 * <p>The denial keeps {@code GROUP_ADD_NOT_PERMITTED} even though the gate is the messaging one. Its message —
 * "You can't add this person to a group" — is accurate here, because in this product a group <em>is</em> a
 * community ({@code CANONICAL_DECISIONS.md} §4), and inventing an error code would mean a change to the
 * documented catalogue for a string that already says the right thing.
 *
 * <h2>A decline is permanent for that community, from anybody</h2>
 * {@code communities_invite_unique} is on {@code (community_id, invitee_id)} — the inviter is not part of the
 * key. So once somebody declines, no member of that community can invite them again. That is the anti-nag rule,
 * and it costs something real: a member cannot invite a person another member already invited. The trade is
 * right, because the invitation already exists and a second one adds nothing.
 */
@Service
public class InviteService {

    private static final Logger log = LoggerFactory.getLogger(InviteService.class);

    /**
     * Outstanding invitations one member may have for one community.
     *
     * <p>Deliberately small. An invitation is a personal act; somebody with twenty of them outstanding is
     * broadcasting, which is what a community's own discovery surface is for.
     */
    public static final int MAX_PENDING_PER_INVITER = 10;

    /** Invitations the caller may have waiting, across every community. */
    private static final int INBOX_PAGE_MAX = 50;
    private static final int INBOX_BATCH = 100;
    /** A work ceiling, not a product invitation limit. Never silently return an estimated count. */
    private static final int INBOX_SCAN_MAX = 1000;

    private final InviteRepository invites;
    private final CommunityRepository communities;
    private final MembershipRepository memberships;
    private final CommunityAuthority authority;
    private final CommunityProjector projector;
    private final MembershipService membership;
    private final PrivacyDecisionService privacy;
    private final AccountDirectory accounts;
    private final DomainEventPublisher events;
    private final Clock clock;

    public InviteService(InviteRepository invites,
                        CommunityRepository communities,
                        MembershipRepository memberships,
                        CommunityAuthority authority,
                        CommunityProjector projector,
                        MembershipService membership,
                        PrivacyDecisionService privacy,
                        AccountDirectory accounts,
                        DomainEventPublisher events,
                        Clock clock) {
        this.invites = invites;
        this.communities = communities;
        this.memberships = memberships;
        this.authority = authority;
        this.projector = projector;
        this.membership = membership;
        this.privacy = privacy;
        this.accounts = accounts;
        this.events = events;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ send

    /**
     * Invites somebody to a community.
     *
     * <p>The profile gate runs first, and it is also the block check: {@code canViewProfile} denies a blocked pair
     * in either direction with {@code USER_NOT_FOUND}. So a blocked account cannot be invited and cannot be probed
     * for through this endpoint, which matters because an invitation is one of the few ways to put a name in front
     * of somebody who has blocked you.
     *
     * @throws NexoraException {@code USER_NOT_FOUND} for an unknown, invisible or blocking account;
     *         {@code FORBIDDEN} when the community disallows member invitations, the invitee is banned, or their
     *         settings decline; {@code ALREADY_MEMBER}; {@code CONFLICT} when an invitation already exists or the
     *         inviter is at their ceiling
     */
    @Transactional
    public UUID invite(NexoraPrincipal actor, UUID communityId, UUID inviteeId) {
        CommunityAuthority.Resolved resolved = authority.requireMember(actor, communityId);
        UUID inviterId = actor.userId();

        if (inviteeId == null || inviteeId.equals(inviterId)) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }
        if (!resolved.community().isMemberInviteEnabled() && !resolved.canModerate()) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        if (resolved.community().isQuarantinedAt(clock.instant())) {
            // Quarantine halts growth. Inviting is growth.
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }

        if (privacy.canViewProfile(actor, inviteeId).isDenied()) {
            throw NexoraException.notFound(ErrorCode.USER_NOT_FOUND);
        }
        if (accounts.findById(inviteeId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.USER_NOT_FOUND);
        }

        // The existing invite row is also the recipient decision/ban lock. Read current membership only after
        // acquiring it, so reissuing an invitation cannot overwrite a just-completed admission or decline.
        Optional<InviteEntity> existing = invites.lockForInvitee(communityId, inviteeId);

        // Membership before the interaction gate, deliberately. The caller is already a member — requireMember
        // passed — so they can read the roster, which means "they are already in" tells them nothing the roster
        // does not. And it is the honest answer: refusing with "you can't add this person" when the truth is
        // "they are already here" sends somebody looking for a privacy setting to change.
        if (memberships.findActive(communityId, inviteeId).isPresent()) {
            throw NexoraException.conflict(ErrorCode.ALREADY_MEMBER);
        }

        // WHO_CAN_MESSAGE, not WHO_CAN_ADD_TO_GROUP. See the class comment: an invitation is strictly weaker
        // than a direct message, and gating on the group-add setting made the feature unreachable by default.
        if (privacy.canInteract(actor, inviteeId, PrivacySetting.WHO_CAN_MESSAGE,
                ErrorCode.GROUP_ADD_NOT_PERMITTED).isDenied()) {
            throw new NexoraException(ErrorCode.GROUP_ADD_NOT_PERMITTED);
        }
        authority.refuseIfBanned(communityId, inviteeId);

        if (invites.countPendingFromInviter(communityId, inviterId) >= MAX_PENDING_PER_INVITER) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        Instant now = clock.instant();
        InviteEntity invite;

        if (existing.isPresent()) {
            InviteEntity row = existing.get();
            if (row.isPending()) {
                throw NexoraException.conflict(ErrorCode.REQUEST_ALREADY_PENDING);
            }
            if (row.isDeclined()) {
                // Permanent for this community, from anybody. See the class comment.
                throw new NexoraException(ErrorCode.FORBIDDEN);
            }
            // ACCEPTED with no active membership means they joined and later left; EXPIRED means nobody
            // answered. Both may be re-issued.
            row.reissue(inviterId, now);
            invites.save(row);
            invite = row;
        } else {
            invite = InviteEntity.pending(Uuid7.generate(), communityId, inviterId, inviteeId, now);
            try {
                invites.saveAndFlush(invite);
            } catch (DataIntegrityViolationException e) {
                // Another member invited them between our read and our write. The unique index is the real
                // guarantee; flushed here so the violation is a clean 409 rather than a 500 at commit.
                log.debug("Invitation race for community {} invitee {}", communityId, inviteeId);
                throw NexoraException.conflict(ErrorCode.REQUEST_ALREADY_PENDING);
            }
        }

        // The invitation row precedes the current community growth lock, consistent with admission/ban.
        invites.flush();
        authority.requireGrowthOpenForUpdate(communityId);
        authority.refuseIfBanned(communityId, inviteeId);
        events.publish(new CommunityEvents.MemberInvited(
                Uuid7.generate(), communityId, invite.getId(), inviterId, inviteeId, now));

        log.info("Invitation {} to community {} sent by {}", invite.getId(), communityId, inviterId);
        return invite.getId();
    }

    // ------------------------------------------------------------------ the invitee's side

    /** The caller's currently reachable pending invitations, newest first. */
    @Transactional(readOnly = true)
    public List<CommunityInviteView> inbox(NexoraPrincipal actor, Integer limit) {
        int size = Math.min(limit == null || limit <= 0 ? 20 : limit, INBOX_PAGE_MAX);
        return visibleInvites(actor, size);
    }

    @Transactional(readOnly = true)
    public long pendingCount(NexoraPrincipal actor) {
        // Count precisely the same authorized projections as the tray, not raw outstanding IDs.
        // A count whose bounded scan cannot finish is unavailable, never an estimate or a fabricated zero.
        return visibleInvites(actor, Integer.MAX_VALUE).size();
    }

    private List<CommunityInviteView> visibleInvites(NexoraPrincipal actor, int size) {
        List<CommunityInviteView> result = new ArrayList<>();
        Instant now = clock.instant();
        Instant before = null;
        UUID beforeId = null;
        int scanned = 0;
        while (scanned < INBOX_SCAN_MAX) {
            int take = Math.min(INBOX_BATCH, INBOX_SCAN_MAX - scanned);
            List<InviteEntity> fetched = invites.findPendingForInvitee(actor.userId(), before, beforeId,
                    Limit.of(take + 1));
            boolean more = fetched.size() > take;
            List<InviteEntity> candidates = more ? fetched.subList(0, take) : fetched;
            if (candidates.isEmpty()) return List.copyOf(result);
            if (candidates.stream().anyMatch(row -> !actor.userId().equals(row.getInviteeId()))) {
                throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
            }
            var eligibleIds = java.util.Set.copyOf(invites.eligibleAmong(actor.userId(), now,
                    candidates.stream().map(InviteEntity::getId).toList()));
            List<InviteEntity> eligible = candidates.stream().filter(row -> eligibleIds.contains(row.getId())).toList();
            Map<UUID, PrivacyDecision> decisions = eligible.isEmpty() ? Map.of()
                    : privacy.canCompleteMutualActionBatch(actor, eligible.stream().map(InviteEntity::getInviterId).distinct().toList());
            if (decisions == null || eligible.stream().anyMatch(row -> {
                PrivacyDecision decision = decisions.get(row.getInviterId());
                return decision == null || (!decision.isAllowed() && decision.rule() == PrivacyDecision.Rule.NONE);
            })) {
                throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
            }
            List<InviteEntity> visible = eligible.stream()
                    .filter(row -> decisions.get(row.getInviterId()).isAllowed()).toList();
            if (!visible.isEmpty()) {
                Map<UUID, CommunityEntity> byId = new HashMap<>();
                for (CommunityEntity community : communities.findAllActiveByIdIn(
                        visible.stream().map(InviteEntity::getCommunityId).toList())) {
                    byId.put(community.getId(), community);
                }
                for (CommunityInviteView item : projector.projectInvites(visible, byId)) {
                    result.add(item);
                    if (result.size() == size) return List.copyOf(result);
                }
            }
            if (!more) return List.copyOf(result);
            scanned += candidates.size();
            InviteEntity last = candidates.getLast();
            before = last.getCreatedAt();
            beforeId = last.getId();
        }
        throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
    }

    /**
     * Accepts an invitation and joins.
     *
     * <p>The ban and membership checks run again here, not only when the invitation was created. An invitation can
     * sit for weeks, and in that time the person may have been banned or may have joined by another route —
     * accepting must not override a ban applied since, and must not attempt a second membership row.
     *
     * @throws NexoraException {@code NOT_FOUND} for a missing, expired or unavailable invitation,
     *         {@code CONFLICT} for an opposite or no-longer-valid prior decision,
     *         {@code COMMUNITY_NOT_FOUND} when the community has closed, {@code FORBIDDEN} when banned
     */
    @Transactional
    public void accept(NexoraPrincipal actor, UUID inviteId) {
        InviteEntity invite = requireOwn(actor, inviteId);
        if (invite.getState() == InviteEntity.State.DECLINED) throw conflictingDecision();

        // The inviter reached out first, so private profile visibility need not be re-tested. A current
        // block or unavailable inviter still refuses a new mutual action without confirming why.
        var decision = privacy.canCompleteMutualAction(actor, invite.getInviterId());
        if (decision == null || !decision.isAllowed()) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        CommunityEntity community = communities.findActiveById(invite.getCommunityId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
        authority.refuseIfBanned(community.getId(), actor.userId());
        boolean alreadyMember = memberships.findActive(community.getId(), actor.userId()).isPresent();
        if (invite.getState() == InviteEntity.State.ACCEPTED) {
            if (alreadyMember) return;
            // An old accepted receipt must never restore membership after leaving or removal.
            throw conflictingDecision();
        }
        if (!alreadyMember && community.isQuarantinedAt(clock.instant())) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        Instant now = clock.instant();
        invite.accept(now);
        invites.save(invite);

        // If they joined by another route, consume the invitation truthfully, but never admit or count twice.
        if (!alreadyMember) {
            membership.admit(community, actor.userId(), invite.getInviterId(), now,
                    CommunityEvents.MemberJoined.Via.INVITE_ACCEPTED);
        }

        log.info("Invitation {} accepted by {}", inviteId, actor.userId());
    }

    /**
     * Declines an invitation. Silent and permanent for that community.
     *
     * <p>The inviter is not told. A "declined" notification is a signal to try again by another route, and it puts
     * a rejection in front of somebody who may respond to it — the same reasoning as a declined message request
     * and a denied join request.
     */
    @Transactional
    public void decline(NexoraPrincipal actor, UUID inviteId) {
        InviteEntity invite = requireOwn(actor, inviteId);
        if (invite.getState() == InviteEntity.State.DECLINED) return;
        if (invite.getState() == InviteEntity.State.ACCEPTED) throw conflictingDecision();
        invite.decline(clock.instant());
        invites.save(invite);
        log.info("Invitation {} declined by {}", inviteId, actor.userId());
    }

    /**
     * Locks the caller's own invitation; an expired invitation is unavailable.
     *
     * <p>The invitee id is part of the lookup rather than compared afterwards, because accepting is the one action
     * where an id from a URL changes somebody's membership. {@code 404} rather than {@code 403} for an invitation
     * addressed to another account: a {@code 403} would confirm that a specific invitation exists.
     */
    private InviteEntity requireOwn(NexoraPrincipal actor, UUID inviteId) {
        return invites.lockOwn(inviteId, actor.userId())
                .filter(invite -> invite.getState() != InviteEntity.State.EXPIRED)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }

    private static NexoraException conflictingDecision() {
        return new NexoraException(ErrorCode.CONFLICT,
                "This invitation was already answered. Refresh your invitations before continuing.");
    }
}
