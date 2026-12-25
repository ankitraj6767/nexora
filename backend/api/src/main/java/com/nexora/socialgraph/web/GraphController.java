package com.nexora.socialgraph.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.domain.MuteEntity;
import com.nexora.socialgraph.domain.RelationshipWriteService;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Social-graph mutations and relationship reads.
 *
 * <h2>Why block and unblock are not step-up protected</h2>
 * Blocking is the control a person reaches for while being harassed. Anything standing between the
 * intention and the effect — a confirmation, a re-authentication, a rate limit — is friction applied to
 * the victim at the worst possible moment. The action is cheap to reverse and cannot harm anyone else, so
 * there is nothing to protect against.
 *
 * <p>Following, by contrast, is rate limited, because bulk following is how reach is farmed.
 */
@RestController
@RequestMapping("/api/v1/graph")
public class GraphController {

    private final RelationshipWriteService writes;
    private final SocialGraph socialGraph;
    private final com.nexora.socialgraph.domain.GraphListService graphLists;
    private final PrivacyDecisionService privacy;
    private final com.nexora.socialgraph.domain.OwnGraphListService ownLists;

    public GraphController(RelationshipWriteService writes,
                           SocialGraph socialGraph,
                           com.nexora.socialgraph.domain.GraphListService graphLists,
                           PrivacyDecisionService privacy,
                           com.nexora.socialgraph.domain.OwnGraphListService ownLists) {
        this.writes = writes;
        this.socialGraph = socialGraph;
        this.graphLists = graphLists;
        this.privacy = privacy;
        this.ownLists = ownLists;
    }

    // ------------------------------------------------------------------ follow

    /**
     * Follows an account.
     *
     * @return whether the edge is active, or pending the target's approval
     */
    @PostMapping("/follows/{targetId}")
    @RequiresPermission(Permission.USERS_FOLLOW_WRITE_OWN)
    public FollowResponse follow(@PathVariable UUID targetId) {
        boolean active = writes.follow(CurrentPrincipal.require(), targetId);
        return new FollowResponse(active, !active);
    }

    @DeleteMapping("/follows/{targetId}")
    @RequiresPermission(Permission.USERS_FOLLOW_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unfollow(@PathVariable UUID targetId) {
        writes.unfollow(CurrentPrincipal.require(), targetId);
    }

    // ------------------------------------------------------------------ follow approval

    /**
     * Follow requests awaiting the caller's approval.
     *
     * <p>These three routes are what make {@code privacy.graph.follow_approval_required} a real setting.
     * Without them, turning it on did not restrict who could follow the account — it stopped anybody from
     * following it at all, since every new edge landed in {@code PENDING}, a pending edge grants nothing,
     * and there was no way to see or approve one.
     */
    @GetMapping("/follow-requests")
    @RequiresPermission(Permission.USERS_FOLLOW_WRITE_OWN)
    public List<PendingFollowView> followRequests(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return writes.pendingFollowRequests(CurrentPrincipal.require(), before, limit).stream()
                .map(p -> new PendingFollowView(p.followId(), p.userId(), p.requestedAt()))
                .toList();
    }

    @GetMapping("/follow-requests/count")
    @RequiresPermission(Permission.USERS_FOLLOW_WRITE_OWN)
    public CountResponse followRequestCount() {
        return new CountResponse(writes.pendingFollowRequestCount(CurrentPrincipal.require()));
    }

    @PostMapping("/follow-requests/{followId}/approve")
    @RequiresPermission(Permission.USERS_FOLLOW_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void approveFollowRequest(@PathVariable UUID followId) {
        writes.approveFollowRequest(CurrentPrincipal.require(), followId);
    }

    @DeleteMapping("/follow-requests/{followId}")
    @RequiresPermission(Permission.USERS_FOLLOW_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void rejectFollowRequest(@PathVariable UUID followId) {
        writes.rejectFollowRequest(CurrentPrincipal.require(), followId);
    }

    // ------------------------------------------------------------------ block

    @PostMapping("/blocks/{targetId}")
    @RequiresPermission(value = Permission.USERS_BLOCK_WRITE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void block(@PathVariable UUID targetId) {
        writes.block(CurrentPrincipal.require(), targetId);
    }

    @DeleteMapping("/blocks/{targetId}")
    @RequiresPermission(value = Permission.USERS_BLOCK_WRITE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unblock(@PathVariable UUID targetId) {
        writes.unblock(CurrentPrincipal.require(), targetId);
    }

    /**
     * The caller's own block list.
     *
     * <p>Not a convenience. A blocked account's profile returns 404 to the blocker as well — the block gate
     * runs before everything and does not care which side is asking — so without this endpoint there is no
     * surface anywhere that can name the people a user has blocked, and no way to offer an unblock short of
     * remembering a raw id. Blocking would be a door that only opens one way.
     *
     * <p>Own-account only, with no moderator override on this route. A list of the people someone is
     * avoiding is among the most sensitive things this product stores.
     */
    @GetMapping("/blocks")
    @RequiresPermission(Permission.USERS_BLOCK_READ_OWN)
    public List<BlockedView> blocks(
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return writes.blockedByCaller(CurrentPrincipal.require(), limit).stream()
                .map(b -> new BlockedView(b.userId(), b.since()))
                .toList();
    }

    // ------------------------------------------------------------------ mute / restrict

    /**
     * Mutes an account.
     *
     * @param days optional. Absent means indefinite; a value means the mute lapses on its own, which is
     *             what "mute for a week" needs in order to work without a cleanup job
     */
    @PostMapping("/mutes/{targetId}")
    @RequiresPermission(Permission.USERS_MUTE_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void mute(@PathVariable UUID targetId,
                     @RequestParam(name = "days", required = false) Integer days,
                     @RequestParam(name = "scope", defaultValue = "ALL") MuteEntity.Scope scope) {
        writes.muteUser(CurrentPrincipal.require(), targetId, scope,
                days == null ? null : Duration.ofDays(days));
    }

    @DeleteMapping("/mutes/{targetId}")
    @RequiresPermission(Permission.USERS_MUTE_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unmute(@PathVariable UUID targetId) {
        writes.unmuteUser(CurrentPrincipal.require(), targetId);
    }

    /**
     * The caller's muted accounts, with each mute's scope and expiry. Keyword mutes are
     * {@code GET /muted-keywords}.
     *
     * <p>Own-account only: there is no path parameter naming whose list, so there is nothing to check. Gated by
     * the write permission, as {@code GET /muted-keywords} and {@code GET /follow-requests} are — anybody who may
     * mute may see what they have muted. A lapsed timed mute is not listed.
     *
     * <h2>Paging</h2>
     * Keyset, newest first: pass the last row's {@code since} as {@code before} and its {@code userId} as
     * {@code beforeId}. Rows are never dropped — a row whose account the caller may no longer see comes back with
     * a null {@code handle} and {@code displayName} so it can still be unmuted — so a short page is the last one.
     */
    @GetMapping("/mutes")
    @RequiresPermission(Permission.USERS_MUTE_WRITE_OWN)
    public List<MutedAccountView> mutes(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "beforeId", required = false) UUID beforeId,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return ownLists.mutedAccounts(CurrentPrincipal.require(), before, beforeId, limit).stream()
                .map(m -> new MutedAccountView(m.userId(), m.handle(), m.displayName(), m.scope().name(),
                        m.expiresAt(), m.since()))
                .toList();
    }

    // ------------------------------------------------------------------ keyword mutes

    /**
     * The caller's muted words, phrases and hashtags.
     *
     * <p>Applied to comment threads (collapsed for the caller), notifications (not raised) and, through
     * {@code posts.api.MutedKeywordFilter}, to feeds. Matching is whole-word and case- and accent-insensitive; see
     * {@code socialgraph.api.MutedKeywordMatcher}.
     */
    @GetMapping("/muted-keywords")
    @RequiresPermission(Permission.USERS_MUTE_WRITE_OWN)
    public List<MutedKeywordView> mutedKeywords() {
        return writes.mutedKeywords(CurrentPrincipal.require()).stream()
                .map(MutedKeywordView::of)
                .toList();
    }

    /**
     * Mutes a keyword. Re-muting an existing one replaces its scope and expiry.
     *
     * @param request {@code keyword} required (a word, a phrase, or {@code #hashtag}); {@code scope} one of
     *                {@code ALL} (default), {@code FEED}, {@code NOTIFICATIONS}; {@code days} optional, absent
     *                means indefinite
     */
    @PostMapping("/muted-keywords")
    @RequiresPermission(Permission.USERS_MUTE_WRITE_OWN)
    @ResponseStatus(HttpStatus.CREATED)
    public MutedKeywordView muteKeyword(
            @org.springframework.web.bind.annotation.RequestBody MuteKeywordRequest request) {
        if (request == null) {
            throw com.nexora.platform.error.NexoraException.validation("keyword", "REQUIRED",
                    "Enter a word, phrase or hashtag to mute.");
        }
        if (request.days() != null && (request.days() < 1 || request.days() > 3650)) {
            throw com.nexora.platform.error.NexoraException.validation("days", "OUT_OF_RANGE",
                    "Mute for between 1 and 3650 days, or leave it open-ended.");
        }
        var actor = CurrentPrincipal.require();
        String stored = writes.muteKeyword(actor, request.keyword(), request.scope(),
                request.days() == null ? null : Duration.ofDays(request.days()));
        return writes.mutedKeywords(actor).stream()
                .filter(k -> k.keyword().equals(stored))
                .findFirst()
                .map(MutedKeywordView::of)
                .orElseThrow();
    }

    /** Unmutes a keyword. {@code keyword} is a query parameter because a phrase or hashtag is awkward in a path. */
    @DeleteMapping("/muted-keywords")
    @RequiresPermission(Permission.USERS_MUTE_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unmuteKeyword(@RequestParam("keyword") String keyword) {
        writes.unmuteKeyword(CurrentPrincipal.require(), keyword);
    }

    public record MuteKeywordRequest(String keyword, MuteEntity.Scope scope, Integer days) {
        /** Never prints the keyword: it is something the caller wants not to see, and says a lot about them. */
        @Override
        public String toString() {
            return "MuteKeywordRequest[scope=%s, days=%s]".formatted(scope, days);
        }
    }

    public record MutedKeywordView(String keyword, String scope, Instant expiresAt, Instant createdAt) {
        static MutedKeywordView of(RelationshipWriteService.MutedKeyword muted) {
            return new MutedKeywordView(muted.keyword(), muted.scope().name(), muted.expiresAt(),
                    muted.createdAt());
        }
    }

    @PostMapping("/restrictions/{targetId}")
    @RequiresPermission(Permission.USERS_RESTRICT_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void restrict(@PathVariable UUID targetId) {
        writes.restrict(CurrentPrincipal.require(), targetId);
    }

    @DeleteMapping("/restrictions/{targetId}")
    @RequiresPermission(Permission.USERS_RESTRICT_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unrestrict(@PathVariable UUID targetId) {
        writes.unrestrict(CurrentPrincipal.require(), targetId);
    }

    /**
     * The accounts the caller has restricted.
     *
     * <p>The only surface that can name them. Restriction is invisible to its target and
     * {@code RelationshipResponse} does not report it either, so without this a restriction could only be lifted
     * by remembering who it was on. Own-account only, with no moderator override. Same paging contract as
     * {@link #mutes}.
     */
    @GetMapping("/restrictions")
    @RequiresPermission(Permission.USERS_RESTRICT_WRITE_OWN)
    public List<ListedAccountView> restrictions(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "beforeId", required = false) UUID beforeId,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return ownLists.restrictedAccounts(CurrentPrincipal.require(), before, beforeId, limit).stream()
                .map(ListedAccountView::of)
                .toList();
    }

    // ------------------------------------------------------------------ close friends

    @PostMapping("/close-friends/{targetId}")
    @RequiresPermission(Permission.USERS_CLOSEFRIENDS_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void addCloseFriend(@PathVariable UUID targetId) {
        writes.addCloseFriend(CurrentPrincipal.require(), targetId);
    }

    @DeleteMapping("/close-friends/{targetId}")
    @RequiresPermission(Permission.USERS_CLOSEFRIENDS_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeCloseFriend(@PathVariable UUID targetId) {
        writes.removeCloseFriend(CurrentPrincipal.require(), targetId);
    }

    /**
     * The caller's close friends: the audience of a {@code CLOSE_FRIENDS} post. Own-account only — the list is
     * one-directional and nobody on it is told they are on it. Same paging contract as {@link #mutes}.
     */
    @GetMapping("/close-friends")
    @RequiresPermission(Permission.USERS_CLOSEFRIENDS_WRITE_OWN)
    public List<ListedAccountView> closeFriends(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "beforeId", required = false) UUID beforeId,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return ownLists.closeFriends(CurrentPrincipal.require(), before, beforeId, limit).stream()
                .map(ListedAccountView::of)
                .toList();
    }

    // ------------------------------------------------------------------ reads

    /**
     * The viewer's relationship to an account.
     *
     * <p>Gated by profile visibility: if the viewer cannot see the profile they do not get to learn
     * whether a relationship exists, since "no relationship with a hidden account" and "no such account"
     * must look the same.
     */
    @GetMapping("/relationship/{targetId}")
    @RequiresPermission(Permission.USERS_PROFILE_READ_PUBLIC)
    public RelationshipResponse relationship(@PathVariable UUID targetId) {
        var viewer = CurrentPrincipal.require();

        PrivacyDecision gate = privacy.canViewProfile(viewer, targetId);
        if (gate.isDenied()) {
            gate.enforce();
        }

        var relationship = socialGraph.relationship(viewer.userId(), targetId);
        var ownFollow = socialGraph.outgoingFollowState(viewer.userId(), targetId);
        // A block can commit between the profile gate and this primary read. Preserve the identical
        // not-found response rather than exposing a stale relationship or pending edge.
        if (relationship.blocked() || ownFollow == SocialGraph.OutgoingFollowState.BLOCKED) {
            throw com.nexora.platform.error.NexoraException.notFound(
                    com.nexora.platform.error.ErrorCode.USER_NOT_FOUND);
        }
        UUID outgoingFriendRequestId = socialGraph.outgoingPendingFriendRequest(viewer.userId(), targetId).orElse(null);
        return new RelationshipResponse(
                ownFollow == SocialGraph.OutgoingFollowState.ACTIVE,
                relationship.targetFollowsViewer(),
                relationship.friends(),
                relationship.targetListsViewerAsCloseFriend(),
                relationship.viewerMutedTarget(),
                ownFollow == SocialGraph.OutgoingFollowState.PENDING,
                outgoingFriendRequestId != null, outgoingFriendRequestId);
        // Two fields are deliberately absent.
        //
        // targetRestrictsViewer, because restriction is invisible by design and an API that reports it
        // converts a de-escalation tool into a notification.
        //
        // blocked, because it could never be true. The canViewProfile gate above rejects a blocked pair in
        // either direction, so this method returns 404 long before it could report a block. The field used
        // to be here and was always false; a client written against it would have shown "not blocked" for
        // every account the caller had blocked. GET /api/v1/graph/blocks is the honest surface for that
        // question.
    }

    /** Follower and following counts, gated by the target's list-visibility settings. */
    @GetMapping("/counts/{targetId}")
    @RequiresPermission(Permission.USERS_PROFILE_READ_PUBLIC)
    public CountsResponse counts(@PathVariable UUID targetId) {
        var viewer = CurrentPrincipal.require();

        PrivacyDecision gate = privacy.canViewProfile(viewer, targetId);
        if (gate.isDenied()) {
            gate.enforce();
        }

        SocialGraph.Counts counts = socialGraph.counts(targetId);
        boolean followers = privacy
                .canViewGraphList(viewer, targetId, PrivacySetting.FOLLOWERS_LIST_VISIBILITY)
                .isAllowed();
        boolean following = privacy
                .canViewGraphList(viewer, targetId, PrivacySetting.FOLLOWING_LIST_VISIBILITY)
                .isAllowed();
        boolean friends = privacy
                .canViewGraphList(viewer, targetId, PrivacySetting.FRIENDS_LIST_VISIBILITY)
                .isAllowed();

        // Null rather than zero for a hidden count. Zero would be a lie a client renders as a fact.
        return new CountsResponse(
                followers ? counts.followers() : null,
                following ? counts.following() : null,
                friends ? counts.friends() : null);
    }

    /**
     * An account's followers.
     *
     * <p>Gated by {@code FOLLOWERS_LIST_VISIBILITY}, which is a <b>different</b> setting from the count. Somebody
     * can legitimately want the number public and the names private: the list is a map of their social circle,
     * and a count is not.
     *
     * <p>Refuses with {@code 403 FOLLOWERS_LIST_PRIVATE} rather than returning an empty array. An empty array
     * is a lie a client renders as "no followers", and it is indistinguishable from an account that genuinely
     * has none — so the person reading it draws a false conclusion about somebody rather than learning that the
     * information is withheld.
     *
     * <p>Until this existed, {@code USERS_FOLLOWERSLIST_READ} was granted, the settings gating it were enforced
     * by the counts endpoint, and {@code FollowRepository.findFollowers} existed — with nothing calling any of
     * them. The counts were readable and the lists behind them were not.
     *
     * <h2>Paging</h2>
     * Keyset, newest edge first: pass the last row's {@code since} as {@code before} and its {@code userId} as
     * {@code beforeId}. {@code before} alone still works and means "strictly older", which can skip an edge that
     * shares the boundary timestamp; {@code beforeId} closes that. The response stays a bare array, so an existing
     * client that sends neither sees exactly the first page it always did. An empty array is the end; a short one
     * is not (unresolvable accounts are dropped after the fetch).
     */
    @GetMapping("/followers/{targetId}")
    @RequiresPermission(Permission.USERS_FOLLOWERSLIST_READ)
    public List<GraphMemberView> followers(
            @PathVariable UUID targetId,
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "beforeId", required = false) UUID beforeId,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return graphLists.followersOf(CurrentPrincipal.require(), targetId, before, beforeId, limit).stream()
                .map(member -> new GraphMemberView(
                        member.userId(), member.handle(), member.displayName(), member.since()))
                .toList();
    }

    /**
     * The accounts this account follows.
     *
     * <p>Gated by {@code FOLLOWING_LIST_VISIBILITY}, separately from the followers list. The two are different
     * disclosures: who follows you is largely other people's choice, and who you follow is entirely yours — and
     * is frequently the more revealing of the two.
     */
    @GetMapping("/following/{targetId}")
    @RequiresPermission(Permission.USERS_FOLLOWINGLIST_READ)
    public List<GraphMemberView> following(
            @PathVariable UUID targetId,
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "beforeId", required = false) UUID beforeId,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return graphLists.followingOf(CurrentPrincipal.require(), targetId, before, beforeId, limit).stream()
                .map(member -> new GraphMemberView(
                        member.userId(), member.handle(), member.displayName(), member.since()))
                .toList();
    }

    // ------------------------------------------------------------------ payloads

    /**
     * One entry in a follower or following list.
     *
     * @param since when the follow began. With {@code userId}, the {@code before}/{@code beforeId} cursor for the
     *              next page
     */
    public record GraphMemberView(UUID userId, String handle, String displayName,
                                  Instant since) {
    }

    /**
     * One entry in the caller's restricted or close-friends list.
     *
     * @param handle      null when the caller may no longer see the account; the row is kept so it can be undone
     * @param displayName null when withheld or unset
     * @param since       when the row was created. With {@code userId}, the {@code before}/{@code beforeId} cursor
     */
    public record ListedAccountView(UUID userId, String handle, String displayName, Instant since) {
        static ListedAccountView of(com.nexora.socialgraph.domain.OwnGraphListService.ListedAccount row) {
            return new ListedAccountView(row.userId(), row.handle(), row.displayName(), row.since());
        }
    }

    /**
     * One entry in the caller's muted-accounts list.
     *
     * @param scope     {@code ALL}, {@code FEED} or {@code NOTIFICATIONS}
     * @param expiresAt null for an open-ended mute
     */
    public record MutedAccountView(UUID userId, String handle, String displayName, String scope,
                                   Instant expiresAt, Instant since) {
    }

    /** @param pending true when the target requires approval, so the client says "Requested" */
    public record FollowResponse(boolean following, boolean pending) {
    }

    /**
     * The viewer's relationship to an account.
     *
     * <p>There is no {@code blocked} field. Reaching this response at all means the pair is not blocked; a
     * blocked pair gets 404 from the gate. See {@link #relationship}.
     * {@code followPending} is only the caller's unapproved outgoing edge, never an incoming request.
     * The friend-request pair is also outgoing only; the ID is the caller's cancel receipt, null otherwise.
     */
    public record RelationshipResponse(
            boolean following,
            boolean followedBy,
            boolean friends,
            boolean closeFriend,
            boolean muted,
            boolean followPending,
            boolean friendRequestPending,
            @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.ALWAYS)
            @io.swagger.v3.oas.annotations.media.Schema(nullable = true)
            UUID outgoingFriendRequestId
    ) {
    }

    public record CountsResponse(Long followers, Long following, Long friends) {
    }

    /**
     * One entry in the caller's block list.
     *
     * @param userId the blocked account; hydrate through the profiles API
     * @param since  when the block was applied
     */
    public record BlockedView(UUID userId, Instant since) {
    }

    /**
     * One follow request awaiting approval.
     *
     * @param followId    the id to approve or reject
     * @param userId      who asked; hydrate through the profiles API
     * @param requestedAt also the {@code before} cursor for the next page
     */
    public record PendingFollowView(UUID followId, UUID userId, Instant requestedAt) {
    }

    public record CountResponse(long count) {
    }
}
