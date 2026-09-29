package com.nexora.posts.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.api.PostView;
import com.nexora.posts.domain.CommunityPinService;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * A community's pinned posts (brief §22 "pinned content").
 *
 * <p>Served by {@code posts} under the community's path for the reason the community timeline is: the answer is
 * {@code PostView}s and {@code communities} must not import {@code posts}. Moderators and the owner pin and unpin;
 * both are written to the community's moderation log. The cap is {@code nexora.posts.community-pins.max-per-community}
 * (three by default).
 */
@RestController
@RequestMapping("/api/v1")
public class CommunityPinController {

    private final CommunityPinService pins;

    public CommunityPinController(CommunityPinService pins) {
        this.pins = pins;
    }

    /** Pinned posts, most recently pinned first. A bare array: it is at most a handful of posts. */
    @GetMapping("/communities/{communityId}/pins")
    @PermitAnonymous(reason = "Pinned posts render at the top of a public community's page, which opens without "
            + "an account. Same gate as the community timeline: a community the viewer cannot read is 404, and "
            + "every pinned post still passes the per-post gate.",
            enrichedWhenAuthenticated = true)
    public List<PostView> pinned(@PathVariable UUID communityId) {
        return pins.pinned(CurrentPrincipal.get(), communityId);
    }

    /** Pins a post. Moderator or owner; idempotent. Returns the pinned list after the change. */
    @PutMapping("/communities/{communityId}/pins/{postId}")
    @RequiresPermission(Permission.COMMUNITIES_POST_MODERATE_MODERATOR)
    public List<PostView> pin(@PathVariable UUID communityId, @PathVariable UUID postId) {
        return pins.pin(CurrentPrincipal.require(), communityId, postId);
    }

    /** Unpins a post. Moderator or owner; idempotent. */
    @DeleteMapping("/communities/{communityId}/pins/{postId}")
    @RequiresPermission(Permission.COMMUNITIES_POST_MODERATE_MODERATOR)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unpin(@PathVariable UUID communityId, @PathVariable UUID postId) {
        pins.unpin(CurrentPrincipal.require(), communityId, postId);
    }
}
