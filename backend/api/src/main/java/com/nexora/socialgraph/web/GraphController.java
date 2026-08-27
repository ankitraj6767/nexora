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
    private final PrivacyDecisionService privacy;

    public GraphController(RelationshipWriteService writes,
                           SocialGraph socialGraph,
                           PrivacyDecisionService privacy) {
        this.writes = writes;
        this.socialGraph = socialGraph;
        this.privacy = privacy;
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
        return new RelationshipResponse(
                relationship.viewerFollowsTarget(),
                relationship.targetFollowsViewer(),
                relationship.friends(),
                relationship.targetListsViewerAsCloseFriend(),
                relationship.viewerMutedTarget(),
                // targetRestrictsViewer is deliberately NOT returned. Restriction is invisible by design,
                // and an API that reports it converts a de-escalation tool into a notification.
                relationship.blocked());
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

    // ------------------------------------------------------------------ payloads

    /** @param pending true when the target requires approval, so the client says "Requested" */
    public record FollowResponse(boolean following, boolean pending) {
    }

    public record RelationshipResponse(
            boolean following,
            boolean followedBy,
            boolean friends,
            boolean closeFriend,
            boolean muted,
            boolean blocked
    ) {
    }

    public record CountsResponse(Long followers, Long following, Long friends) {
    }
}
