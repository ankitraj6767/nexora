package com.nexora.communities.web;

import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.JoinRequestView;
import com.nexora.communities.domain.CommunityContentService;
import com.nexora.communities.domain.JoinRequestService;
import com.nexora.communities.domain.MembershipService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The community moderator's surface: the approval queue, removals, bans, roles and the log.
 *
 * <h2>Every route here is container-scoped</h2>
 * The permissions are named {@code …:moderator} and are held by every {@code USER}, which looks alarming until you
 * see what actually gates them: the caller's {@code communities_membership} row for the community in the path. RBAC
 * decides that "banning somebody from a community" is a kind of action that exists; the membership row decides
 * <em>where</em> the caller may do it ({@code RBAC_MATRIX.md} §5.4). A platform {@code MODERATOR} role grants
 * nothing here, and a community moderator gains nothing outside their community.
 *
 * <h2>Nothing here is anonymous, and nothing here is a platform action</h2>
 * A community moderator cannot see a member's email, sessions, strikes, reports or any other community's contents.
 * The one thing they can do that reaches beyond their community is nothing at all — which is the design.
 */
@RestController
@RequestMapping("/api/v1")
public class CommunityModerationController {

    private final MembershipService memberships;
    private final JoinRequestService joinRequests;
    private final CommunityContentService content;

    public CommunityModerationController(MembershipService memberships,
                                         JoinRequestService joinRequests,
                                         CommunityContentService content) {
        this.memberships = memberships;
        this.joinRequests = joinRequests;
        this.content = content;
    }

    // ------------------------------------------------------------------ the approval queue

    /**
     * The pending join requests, oldest first.
     *
     * <p>Oldest-first because a queue worked newest-first starves its oldest entries, and the oldest entry is the
     * person who has been waiting longest for an answer.
     *
     * <p>Includes each applicant's message. Only moderators reach this: a member cannot enumerate who has asked to
     * join, because "who tried to get into this group and was refused" must not be an endpoint.
     */
    @GetMapping("/communities/{communityId}/join-requests")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_APPROVE_MODERATOR)
    public Page<JoinRequestView> queue(
            @PathVariable UUID communityId,
            @RequestParam(name = "limit", required = false) Integer limit,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return joinRequests.queue(CurrentPrincipal.require(), communityId, limit, cursor);
    }

    /**
     * Approves a request and admits the applicant.
     *
     * <p>The ban check runs again here. A request can sit in the queue for weeks, and a ban applied in the meantime
     * has to win — otherwise approving would silently undo a moderation decision from a screen that gives no hint
     * it is doing so.
     */
    @PostMapping("/communities/{communityId}/join-requests/{requestId}/approve")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_APPROVE_MODERATOR)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void approve(@PathVariable UUID communityId, @PathVariable UUID requestId) {
        joinRequests.approve(CurrentPrincipal.require(), communityId, requestId);
    }

    /**
     * Denies a request.
     *
     * <p>The applicant is not notified. A denial notification turns a quiet "no" into a prompt to try again from
     * another account, and puts a moderator's decision in front of somebody who may respond to it. The applicant
     * can see the request is no longer pending on their own list, which is the honest amount of information.
     *
     * <p>{@code reason} is for co-moderators and is never shown to the applicant.
     */
    @PostMapping("/communities/{communityId}/join-requests/{requestId}/deny")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_APPROVE_MODERATOR)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deny(@PathVariable UUID communityId, @PathVariable UUID requestId,
                     @RequestBody(required = false) ReasonRequest request) {
        joinRequests.deny(CurrentPrincipal.require(), communityId, requestId,
                request == null ? null : request.reason());
    }

    // ------------------------------------------------------------------ membership actions

    /**
     * Removes a member without banning them.
     *
     * <p>A moderator cannot remove another moderator or the owner. Without that rule two moderators can remove each
     * other and whoever taps first controls the community — and a compromised moderator account could evict
     * everybody able to undo it.
     *
     * <p>Separate from banning so a community can clear out an inactive or mistaken member without permanently
     * excluding them. Conflating the two makes every removal maximal.
     */
    @DeleteMapping("/communities/{communityId}/members/{memberId}")
    @RequiresPermission(Permission.COMMUNITIES_MEMBERSHIP_REMOVE_MODERATOR)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeMember(@PathVariable UUID communityId, @PathVariable UUID memberId,
                             @RequestBody(required = false) ReasonRequest request) {
        memberships.removeMember(CurrentPrincipal.require(), communityId, memberId,
                request == null ? null : request.reason());
    }

    /**
     * Promotes a member to moderator, or demotes one back to member. Owner only.
     *
     * <p>{@code OWNER} cannot be assigned here — ownership transfer is its own endpoint and moves the
     * {@code owner_id} column with it. Allowing it would produce two rows claiming ownership while the column named
     * one of them, which the owner gate then refuses for both.
     */
    @PutMapping("/communities/{communityId}/members/{memberId}/role")
    @RequiresPermission(Permission.COMMUNITIES_ROLE_ASSIGN_OWNER)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void assignRole(@PathVariable UUID communityId, @PathVariable UUID memberId,
                           @Valid @RequestBody RoleRequest request) {
        memberships.assignRole(CurrentPrincipal.require(), communityId, memberId, request.role());
    }

    // ------------------------------------------------------------------ bans

    /**
     * Bans an account from the community.
     *
     * <p>Removes any current membership and withdraws any pending join request in the same transaction. A ban that
     * left the membership intact would be a label with no effect until the person happened to leave, and the
     * moderator would reasonably believe they had acted.
     *
     * <p>{@code expiresAt} is optional; omitting it is an indefinite ban. Not defaulted to a duration, because
     * silently expiring a ban a moderator meant to be permanent is the worse of the two mistakes.
     */
    @PostMapping("/communities/{communityId}/bans")
    @RequiresPermission(Permission.COMMUNITIES_BAN_WRITE_MODERATOR)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void ban(@PathVariable UUID communityId, @Valid @RequestBody BanRequest request) {
        memberships.ban(CurrentPrincipal.require(), communityId, request.userId(),
                request.reason(), request.expiresAt());
    }

    /**
     * Lifts a ban.
     *
     * <p>Does not restore membership: rejoining is the person's decision, and re-admitting them silently would put
     * somebody back into a community they may no longer want to be in, without ever telling them the ban was
     * lifted.
     */
    @DeleteMapping("/communities/{communityId}/bans/{userId}")
    @RequiresPermission(Permission.COMMUNITIES_BAN_WRITE_MODERATOR)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unban(@PathVariable UUID communityId, @PathVariable UUID userId) {
        memberships.unban(CurrentPrincipal.require(), communityId, userId);
    }

    /**
     * The ban list, including bans that have lapsed.
     *
     * <p>Lapsed bans are included deliberately: a moderator deciding what to do about somebody needs to see that
     * they were banned before and that it expired. A list of only current bans hides the repeat pattern, which is
     * usually the most relevant fact.
     */
    @GetMapping("/communities/{communityId}/bans")
    @RequiresPermission(Permission.COMMUNITIES_BAN_WRITE_MODERATOR)
    public List<MembershipService.BanView> bans(
            @PathVariable UUID communityId,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return memberships.bans(CurrentPrincipal.require(), communityId, limit);
    }

    // ------------------------------------------------------------------ the log

    /**
     * The community's moderation log.
     *
     * <p>Visible to all of the community's moderators, which is why it exists: without a shared log, co-moderators
     * duplicate work and members accuse them of acting arbitrarily. Not visible to members, because the entries
     * name people and carry notes written for colleagues.
     *
     * <p>This is <b>not</b> the platform audit trail. It has no hash chain and no append-only guarantee, and it must
     * never be cited as evidence in a platform enforcement decision — a community-writable log would let an owner
     * write their own exculpatory history.
     */
    @GetMapping("/communities/{communityId}/moderation-log")
    @RequiresPermission(Permission.COMMUNITIES_REPORT_READ_MODERATOR)
    public List<CommunityContentService.LogEntryView> moderationLog(
            @PathVariable UUID communityId,
            @RequestParam(name = "limit", required = false) Integer limit,
            // Keyset: the last entry's createdAt and id, together. Either alone reads the first page.
            @RequestParam(name = "before", required = false) java.time.Instant before,
            @RequestParam(name = "beforeId", required = false) UUID beforeId) {
        return content.moderationLog(CurrentPrincipal.require(), communityId, limit, before, beforeId);
    }

    // ------------------------------------------------------------------ payloads

    /** A moderator note for co-moderators. Never shown to the subject. */
    public record ReasonRequest(@Size(max = 500) String reason) {
    }

    public record RoleRequest(@NotNull CommunityRole role) {
    }

    /** @param expiresAt null for an indefinite ban */
    public record BanRequest(
            @NotNull UUID userId,
            @Size(max = 500) String reason,
            Instant expiresAt
    ) {
    }
}
