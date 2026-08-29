package com.nexora.communities.web;

import com.nexora.communities.api.CommunityMemberView;
import com.nexora.communities.api.JoinRequestView;
import com.nexora.communities.domain.JoinRequestEntity;
import com.nexora.communities.domain.JoinRequestService;
import com.nexora.communities.domain.MembershipService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * Joining, leaving, the roster, and the caller's own join requests.
 *
 * <h2>One endpoint to join, two possible outcomes</h2>
 * {@code POST /join} either grants membership or files a request, depending on the community's
 * {@code approvalRequired}. A client cannot reliably know which it needs — the setting can change between
 * rendering the button and pressing it — so the server decides and the response says which happened. Two
 * endpoints would mean a client that guessed wrong either fails or silently does the other thing.
 */
@RestController
@RequestMapping("/api/v1")
public class CommunityMembershipController {

    private final MembershipService memberships;
    private final JoinRequestService joinRequests;

    public CommunityMembershipController(MembershipService memberships,
                                         JoinRequestService joinRequests) {
        this.memberships = memberships;
        this.joinRequests = joinRequests;
    }

    // ------------------------------------------------------------------ join and leave

    /**
     * Joins the community, or asks to.
     *
     * <p>{@code 200} rather than {@code 201} because the common case is not the creation of a resource the client
     * addresses afterwards, and because the two outcomes would otherwise need different statuses for what is one
     * action to the user.
     */
    @PostMapping("/communities/{communityId}/join")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_JOIN)
    public MembershipService.JoinOutcome join(@PathVariable UUID communityId,
                                              @Valid @RequestBody(required = false) JoinRequest request) {
        return memberships.join(CurrentPrincipal.require(), communityId,
                request == null ? null : request.message());
    }

    /**
     * Leaves the community.
     *
     * <p>Refused for the owner: leaving would strand the community with an {@code owner_id} nobody can act as, so
     * no member could ever change its settings again. The owner transfers ownership or closes it, and both are
     * deliberate acts.
     */
    @PostMapping("/communities/{communityId}/leave")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_LEAVE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void leave(@PathVariable UUID communityId) {
        memberships.leave(CurrentPrincipal.require(), communityId);
    }

    // ------------------------------------------------------------------ roster

    /**
     * The roster, newest members first.
     *
     * <p>Requires content access rather than merely knowing the community exists. For a {@code RESTRICTED}
     * community "who is in here" is exactly what membership protects, so a non-member gets {@code 403} — honest,
     * because they can see the community and cannot see its members.
     *
     * <p>{@code totalCount} is populated here, unusually for a list endpoint: it is the community's maintained
     * member counter, so it costs nothing and the product genuinely displays it.
     */
    @GetMapping("/communities/{communityId}/members")
    @PermitAnonymous(reason = "The roster of a PUBLIC community is readable without an account, and is limited "
            + "to handle and display name by construction. A RESTRICTED community refuses non-members with "
            + "403 and a PRIVATE one returns 404 before this is reached.",
            enrichedWhenAuthenticated = true)
    public Page<CommunityMemberView> roster(
            @PathVariable UUID communityId,
            @RequestParam(name = "limit", required = false) Integer limit,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return memberships.roster(CurrentPrincipal.get(), communityId, limit, cursor);
    }

    // ------------------------------------------------------------------ the caller's own requests

    /**
     * The caller's pending join requests, across every community.
     *
     * <p>Exists so somebody can see what they are waiting on and withdraw it. Without it a pending request is
     * invisible to the person who made it — they cannot read the community's queue — which is the same shape as
     * the follow-request gap recorded in {@code TODO.md}, avoided here rather than discovered later.
     */
    @GetMapping("/communities/join-requests/mine")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_JOIN)
    public List<JoinRequestView> myJoinRequests(
            @RequestParam(name = "limit", required = false) Integer limit) {
        return joinRequests.mine(CurrentPrincipal.require(), limit);
    }

    /**
     * Withdraws the caller's own request.
     *
     * <p>{@code 404} for a request belonging to somebody else, never {@code 403}: confirming it exists would tell
     * the caller that a specific account has applied to a specific community.
     */
    @DeleteMapping("/communities/join-requests/{requestId}")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_JOIN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void cancelJoinRequest(@PathVariable UUID requestId) {
        joinRequests.cancel(CurrentPrincipal.require(), requestId);
    }

    // ------------------------------------------------------------------ payloads

    /** @param message optional note to the moderators, used only when the community reviews requests */
    public record JoinRequest(@Size(max = JoinRequestEntity.MESSAGE_MAX) String message) {
    }
}
