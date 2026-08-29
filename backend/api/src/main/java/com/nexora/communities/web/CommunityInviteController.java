package com.nexora.communities.web;

import com.nexora.communities.api.CommunityInviteView;
import com.nexora.communities.domain.InviteService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import org.springframework.http.HttpStatus;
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
 * Community invitations.
 *
 * <p>An invitation is an outbound message to somebody who has not asked for one, so it is bounded like one: the
 * community's {@code memberInviteEnabled} switch, the recipient's {@code WHO_CAN_ADD_TO_GROUP} setting, a per-member
 * ceiling on outstanding invitations, and a block check that runs before an invitation can exist. Details on
 * {@link InviteService}.
 *
 * <h2>A decline is silent and permanent for that community</h2>
 * The inviter is not told, for the same reason a declined message request and a denied join request are silent: a
 * rejection notification is a prompt to try again by another route. And because the uniqueness constraint is on
 * (community, invitee) rather than (community, inviter, invitee), a decline stops <em>every</em> member of that
 * community from inviting the same person again — which is what makes it a decision rather than a delay.
 */
@RestController
@RequestMapping("/api/v1")
public class CommunityInviteController {

    private final InviteService invites;

    public CommunityInviteController(InviteService invites) {
        this.invites = invites;
    }

    // ------------------------------------------------------------------ sending

    /**
     * Invites somebody to a community.
     *
     * <p>{@code 404 USER_NOT_FOUND} for an account that has blocked the caller, is invisible to them, or does not
     * exist — one response for all three, because distinguishing them would make this endpoint a way to test whether
     * a specific person has blocked you.
     */
    @PostMapping("/communities/{communityId}/invites")
    @RequiresPermission(Permission.COMMUNITIES_INVITE_WRITE_MEMBER)
    @ResponseStatus(HttpStatus.CREATED)
    public InviteCreated invite(@PathVariable UUID communityId,
                                @Valid @RequestBody InviteRequest request) {
        return new InviteCreated(
                invites.invite(CurrentPrincipal.require(), communityId, request.userId()));
    }

    // ------------------------------------------------------------------ receiving

    /**
     * The caller's pending invitations.
     *
     * <p>Carries enough of each community to decide without accepting first — its name, slug and size — which
     * matters for a {@code PRIVATE} community the invitee cannot look up. Without those fields an invitation would be
     * a decision made blind, and the safe answer to a blind decision is always to decline.
     */
    @GetMapping("/communities/invites")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_JOIN)
    public List<CommunityInviteView> inbox(
            @RequestParam(name = "limit", required = false) Integer limit) {
        return invites.inbox(CurrentPrincipal.require(), limit);
    }

    /** How many invitations are waiting, for a badge. */
    @GetMapping("/communities/invites/count")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_JOIN)
    public InviteCount count() {
        return new InviteCount(invites.pendingCount(CurrentPrincipal.require()));
    }

    /**
     * Accepts an invitation and joins.
     *
     * <p>The ban and membership checks run again here, not only when the invitation was created. An invitation can
     * sit for weeks: accepting must not override a ban applied since, and must not attempt a second membership row
     * for somebody who joined by another route in the meantime.
     */
    @PostMapping("/communities/invites/{inviteId}/accept")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_JOIN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void accept(@PathVariable UUID inviteId) {
        invites.accept(CurrentPrincipal.require(), inviteId);
    }

    /** Declines an invitation. Silent to the inviter, and permanent for that community. */
    @PostMapping("/communities/invites/{inviteId}/decline")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_JOIN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void decline(@PathVariable UUID inviteId) {
        invites.decline(CurrentPrincipal.require(), inviteId);
    }

    // ------------------------------------------------------------------ payloads

    public record InviteRequest(@NotNull UUID userId) {
    }

    public record InviteCreated(UUID inviteId) {
    }

    public record InviteCount(long pending) {
    }
}
