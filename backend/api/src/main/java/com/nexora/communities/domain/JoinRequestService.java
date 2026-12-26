package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityEvents;
import com.nexora.communities.api.JoinRequestView;
import com.nexora.communities.infrastructure.JoinRequestRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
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
 * The approval queue: reading it, deciding it, and withdrawing from it.
 *
 * <p>Filing a request lives on {@link MembershipService#join}, because from the applicant's point of view there is
 * one action — "join this community" — and which of the two things happens is the community's setting, not their
 * choice.
 *
 * <h2>The queue is oldest-first</h2>
 * A queue worked newest-first starves its oldest entries, and the oldest entry is the person who has been waiting
 * longest for an answer. "I applied months ago and never heard back" is a newest-first queue, every time.
 *
 * <h2>A denial is not a permanent bar</h2>
 * The row is kept so a moderator can see this account has asked before, which is often the most relevant fact
 * about the request in front of them. But re-applying is allowed: a community's answer can change, and the
 * alternative is a shadow ban nobody chose. A moderator who wants permanence uses a ban, which is deliberate,
 * logged and reversible by name.
 */
@Service
public class JoinRequestService {

    private static final Logger log = LoggerFactory.getLogger(JoinRequestService.class);

    private static final int QUEUE_PAGE_MAX = 50;
    private static final String ENDPOINT_QUEUE = "communities.join-requests";

    private final JoinRequestRepository joinRequests;
    private final CommunityAuthority authority;
    private final CommunityProjector projector;
    private final MembershipService membership;
    private final CommunityModerationLog moderationLog;
    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final PrivacyDecisionService privacy;
    private final Clock clock;

    public JoinRequestService(JoinRequestRepository joinRequests,
                             CommunityAuthority authority,
                             CommunityProjector projector,
                             MembershipService membership,
                             CommunityModerationLog moderationLog,
                             SignedCursor cursors,
                             NexoraProperties properties,
                             PrivacyDecisionService privacy,
                             Clock clock) {
        this.joinRequests = joinRequests;
        this.authority = authority;
        this.projector = projector;
        this.membership = membership;
        this.moderationLog = moderationLog;
        this.cursors = cursors;
        this.limits = properties.limits();
        this.privacy = privacy;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ read

    /**
     * The pending queue for one community. Moderator or owner.
     *
     * <p>Includes each applicant's message, which is the point of the queue: deciding without it means deciding
     * on a handle. Only moderators reach this — a member cannot enumerate who has asked to join, because "who
     * tried to get into this group and was refused" is a list that must not be an endpoint.
     */
    @Transactional(readOnly = true)
    public Page<JoinRequestView> queue(NexoraPrincipal actor, UUID communityId, Integer limit,
                                       String cursor) {
        authority.requireModerator(actor, communityId);

        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), QUEUE_PAGE_MAX);
        UUID viewerId = actor.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT_QUEUE, communityId);

        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_QUEUE, filterHash);
        CommunityReaderPage.Result<JoinRequestView> page = CommunityReaderPage.scan(size,
                CommunityReaderPage.boundary(decoded),
                (after, fetch) -> joinRequests.findQueue(communityId,
                        after == null ? null : after.at(), after == null ? null : after.id(), Limit.of(fetch)),
                rows -> projector.projectModeratorQueue(CommunityReaderPage.contextualRows(actor, rows, true,
                        JoinRequestEntity::getUserId, privacy)),
                row -> new CommunityReaderPage.Boundary(row.getCreatedAt(), row.getId()),
                view -> new CommunityReaderPage.Boundary(view.createdAt(), view.id()));
        CommunityReaderPage.Boundary next = page.next();
        String nextCursor = next == null ? null : cursors.encode(new Cursor(next.at().toString(), next.id(),
                viewerId, ENDPOINT_QUEUE, filterHash, clock.instant()));
        return Page.of(page.items(), nextCursor, joinRequests.countPending(communityId));
    }

    /**
     * The caller's own pending requests, across every community.
     *
     * <p>Exists so somebody can find out what they are waiting on and withdraw it. Without this endpoint a
     * pending request is invisible to the person who made it — they cannot see the community's queue, so they
     * would have no way to know whether their request still stood. That is the same shape as the follow-request
     * gap recorded in {@code TODO.md}, and it is avoided here rather than discovered later.
     */
    @Transactional(readOnly = true)
    public List<JoinRequestView> mine(NexoraPrincipal actor, Integer limit) {
        int size = Math.min(limit == null || limit <= 0 ? 20 : limit, QUEUE_PAGE_MAX);
        List<JoinRequestEntity> rows = joinRequests.findOwnPending(actor.userId(), Limit.of(size));
        // Their own message back, so the surface can show what they wrote.
        return projector.projectJoinRequests(rows, true);
    }

    // ------------------------------------------------------------------ decide

    /**
     * Approves a request and admits the applicant. Moderator or owner.
     *
     * <p>The ban check is repeated here even though {@link MembershipService#join} already ran it. The request may
     * have sat in the queue for weeks, and a ban applied in the meantime has to win — approving a banned account
     * would silently undo a moderation decision, from a screen that gives no hint it is doing so.
     *
     * @throws NexoraException {@code REPORT_NOT_FOUND}-shaped {@code NOT_FOUND} for an unknown or already-decided
     *         request, {@code FORBIDDEN} when the applicant is banned
     */
    @Transactional
    public void approve(NexoraPrincipal actor, UUID communityId, UUID requestId) {
        CommunityAuthority.Resolved resolved = authority.requireModerator(actor, communityId);
        if (resolved.quarantined()) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        JoinRequestEntity request = requirePendingInCommunity(communityId, requestId);
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId(), request.getUserId());
        authority.requireUnchangedMembership(resolved.membership(), locked);
        refuseIfBlocked(actor, request.getUserId());

        authority.refuseIfBanned(communityId, request.getUserId());

        Instant now = clock.instant();
        request.approve(actor.userId(), now);
        joinRequests.save(request);

        membership.admit(resolved.community(), request.getUserId(), null, now,
                CommunityEvents.MemberJoined.Via.REQUEST_APPROVED);
        // Admit flushes a new target membership before taking the live community lock. The actor row
        // was already locked above; verify the current community/role on that same transaction.
        authority.requireCurrentModeratorForMutation(actor, communityId);

        moderationLog.record(communityId, actor.userId(),
                ModerationLogEntity.Action.JOIN_REQUEST_APPROVED,
                ModerationLogEntity.TargetType.JOIN_REQUEST, requestId, null);

        log.info("Join request {} for community {} approved by {}", requestId, communityId,
                actor.userId());
    }

    /**
     * Denies a request. Moderator or owner.
     *
     * <p>The applicant is not notified. A denial notification turns a quiet "no" into a signal to try again from
     * another account, and it puts a moderator's decision in front of somebody who may respond to it — which is
     * the thing volunteer moderators most often ask to be protected from. They can see the request is no longer
     * pending on their own list, which is the honest amount of information.
     *
     * @param reason optional note for co-moderators. Never shown to the applicant
     */
    @Transactional
    public void deny(NexoraPrincipal actor, UUID communityId, UUID requestId, String reason) {
        CommunityAuthority.Resolved resolved = authority.requireModerator(actor, communityId);
        JoinRequestEntity request = requirePendingInCommunity(communityId, requestId);
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId());
        authority.requireUnchangedMembership(resolved.membership(), locked);
        authority.requireCurrentModeratorForMutation(actor, communityId);
        refuseIfBlocked(actor, request.getUserId());

        request.deny(actor.userId(), clock.instant());
        joinRequests.save(request);

        moderationLog.record(communityId, actor.userId(),
                ModerationLogEntity.Action.JOIN_REQUEST_DENIED,
                ModerationLogEntity.TargetType.JOIN_REQUEST, requestId, reason);

        log.info("Join request {} for community {} denied by {}", requestId, communityId,
                actor.userId());
    }

    /**
     * Withdraws the caller's own request.
     *
     * <p>{@code 404} for a request belonging to somebody else, not {@code 403}. A {@code 403} would confirm the
     * request exists, which tells the caller that a specific account has applied to a specific community.
     */
    @Transactional
    public void cancel(NexoraPrincipal actor, UUID requestId) {
        JoinRequestEntity request = joinRequests.lockOwnPending(requestId, actor.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        request.cancel(clock.instant());
        joinRequests.save(request);
        log.info("Join request {} withdrawn by {}", requestId, actor.userId());
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Loads a pending request while proving it belongs to the community in the path.
     *
     * <p>The community id is part of the check rather than trusted from the request row. Without it, a moderator
     * of community A could decide community B's request by passing B's request id to A's endpoint — the
     * permission check passes, because they really are a moderator, just not of the community that owns the row.
     */
    /**
     * A moderator cannot decide a request across a block or an unresolved reachability decision. Same {@code 404} a missing
     * request gets, so the refusal does not confirm the block ({@code PRIVACY_MODEL.md} §4.1).
     */
    private void refuseIfBlocked(NexoraPrincipal actor, UUID applicantId) {
        PrivacyDecision decision = privacy.canCompleteMutualAction(actor, applicantId);
        if (!CommunityReaderPage.managerActionAllowed(decision)) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
    }

    private JoinRequestEntity requirePendingInCommunity(UUID communityId, UUID requestId) {
        return joinRequests.lockPendingInCommunity(requestId, communityId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }
}
