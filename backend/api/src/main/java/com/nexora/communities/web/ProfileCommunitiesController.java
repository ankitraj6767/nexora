package com.nexora.communities.web;

import com.nexora.communities.api.CommunityView;
import com.nexora.communities.domain.ProfileCommunitiesService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * A profile's Communities tab.
 *
 * <p>Its own controller rather than a route on {@link CommunityController} because the subject is a person, not a
 * community: the gates are the person's profile and their {@code privacy.profile.communities_visibility}, and only
 * then each community's visibility. See {@link ProfileCommunitiesService} for the order and why it matters.
 *
 * <p>Addressed by user id, the same as the graph lists; the profile page already holds it.
 */
@RestController
@RequestMapping("/api/v1")
public class ProfileCommunitiesController {

    private final ProfileCommunitiesService profileCommunities;

    public ProfileCommunitiesController(ProfileCommunitiesService profileCommunities) {
        this.profileCommunities = profileCommunities;
    }

    /**
     * The communities {@code userId} belongs to, as the caller may see them, newest membership first.
     *
     * <p>{@code 404 USER_NOT_FOUND} when the profile is not visible (including a block in either direction);
     * {@code 403 COMMUNITIES_LIST_PRIVATE} when the profile is and the tab is not. The owner sees every community
     * they are in; anybody else sees public ones, restricted ones they share, and never private ones.
     */
    @GetMapping("/communities/joined-by/{userId}")
    @RequiresPermission(Permission.COMMUNITIES_COMMUNITY_READ)
    public Page<CommunityView> joinedBy(@PathVariable UUID userId,
                                        @RequestParam(name = "limit", required = false) Integer limit,
                                        @RequestParam(name = "cursor", required = false) String cursor) {
        return profileCommunities.communitiesOf(CurrentPrincipal.require(), userId, limit, cursor);
    }
}
