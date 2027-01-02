package com.nexora.pages.domain;

import com.nexora.pages.api.PageMemberView;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageView;
import com.nexora.pages.infrastructure.PageFollowerRepository;
import com.nexora.pages.infrastructure.PageRoleRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.profiles.api.ProfileSummary;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Builds page projections.
 *
 * <p>Separate from the services for batching: a discovery page of twenty pages needs, per page, the viewer's role
 * and whether they follow it. Asked per row that is forty queries; asked here it is two, whatever the page size.
 *
 * <h2>Contact details are shown to role holders and to followers of a published page, and to nobody else</h2>
 * A published page's contact address is published on purpose — that is what a "contact us" button is. But it is
 * also the field most worth scraping, so it is withheld from an anonymous bulk read of the discovery list: a card
 * in a list does not need it, and the page's own screen does.
 */
@Component
public class PageProjector {

    private final PageRoleRepository roles;
    private final PageFollowerRepository followers;
    private final ProfileSummaries profiles;

    public PageProjector(PageRoleRepository roles,
                         PageFollowerRepository followers,
                         ProfileSummaries profiles) {
        this.roles = roles;
        this.followers = followers;
        this.profiles = profiles;
    }

    /**
     * One page, with the caller's standing already resolved by {@link PageAuthority}.
     *
     * <p>Takes the {@code Resolved} rather than an id so this cannot re-read the role the gate has already
     * loaded, and so it cannot reach a different answer than the gate did.
     */
    @Transactional(readOnly = true)
    public PageView project(NexoraPrincipal viewer, PageAuthority.Resolved resolved) {
        UUID viewerId = viewerIdOf(viewer);
        PageEntity page = resolved.page();
        var follow = viewerId == null ? null : requireFollowSnapshot(
                followSnapshots(viewerId, List.of(page.getId())), page.getId());
        return build(page, resolved.role(), follow == null ? page.getFollowerCount() : follow.getFollowerCount(),
                follow != null && follow.getViewerFollows(), resolved.canPublish(), true);
    }

    /**
     * A page of pages, in a fixed number of queries.
     *
     * <p>Contact details are withheld from every row — see the class comment. A page whose state hides it from
     * this viewer is dropped rather than rendered, applying the same rule {@link PageAuthority#attach} enforces
     * for a single read but without throwing: one draft in a list must not fail the whole page.
     */
    @Transactional(readOnly = true)
    public List<PageView> projectAll(NexoraPrincipal viewer, List<PageEntity> pages) {
        if (pages.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewerIdOf(viewer);
        List<UUID> ids = pages.stream().map(PageEntity::getId).toList();

        Map<UUID, PageRole> mine = new HashMap<>();
        Map<UUID, PageFollowerRepository.FollowSnapshot> followed = Map.of();
        if (viewerId != null) {
            roles.findRolesIn(viewerId, ids)
                    .forEach(row -> mine.put(row.getPageId(), row.getRole()));
            followed = followSnapshots(viewerId, ids);
        }

        List<PageView> views = new ArrayList<>(pages.size());
        for (PageEntity page : pages) {
            PageRole role = mine.get(page.getId());
            if (page.isDeleted() || (!page.getState().isPublic() && role == null)) {
                continue;
            }
            boolean canPublish = role != null && role.canPublish() && page.getState().acceptsContent();
            var follow = viewerId == null ? null : requireFollowSnapshot(followed, page.getId());
            views.add(build(page, role, follow == null ? page.getFollowerCount() : follow.getFollowerCount(),
                    follow != null && follow.getViewerFollows(), canPublish, false));
        }
        return List.copyOf(views);
    }

    /**
     * The role roster. Role holders only, enforced at the service layer.
     *
     * <p>Members whose account no longer resolves are omitted, so the roster can be shorter than the number of
     * role rows. A row for an account that no longer exists is a row nobody can revoke, and it would be the one
     * place a deleted account's id still leaks into a list.
     */
    @Transactional(readOnly = true)
    public List<PageMemberView> projectRoster(NexoraPrincipal viewer, List<PageRoleEntity> rows) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Set<UUID> userIds = new LinkedHashSet<>();
        rows.forEach(row -> userIds.add(row.getUserId()));
        Map<UUID, ProfileSummary> summaries = profiles.summariesOf(viewer, userIds);

        List<PageMemberView> views = new ArrayList<>(rows.size());
        for (PageRoleEntity row : rows) {
            ProfileSummary summary = summaries.get(row.getUserId());
            if (summary == null) {
                continue;
            }
            views.add(new PageMemberView(row.getUserId(), summary.handle(), summary.displayName(),
                    summary.avatarMediaId(), row.getRole(), row.getGrantedBy(), row.getCreatedAt()));
        }
        return List.copyOf(views);
    }

    private Map<UUID, PageFollowerRepository.FollowSnapshot> followSnapshots(UUID viewerId, List<UUID> pageIds) {
        Map<UUID, PageFollowerRepository.FollowSnapshot> snapshots = new HashMap<>();
        followers.findFollowSnapshots(viewerId, pageIds).forEach(row -> snapshots.put(row.getPageId(), row));
        return snapshots;
    }

    private static PageFollowerRepository.FollowSnapshot requireFollowSnapshot(
            Map<UUID, PageFollowerRepository.FollowSnapshot> snapshots, UUID pageId) {
        var snapshot = snapshots.get(pageId);
        if (snapshot == null) {
            // A missing current stored count/edge is not zero or "not following".
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return snapshot;
    }

    /**
     * @param includeContact false for list surfaces. See the class comment on why the contact fields are the
     *                       ones worth withholding from a bulk read
     */
    private static PageView build(PageEntity page, PageRole viewerRole, int followerCount, boolean viewerFollows,
                                  boolean canPublish, boolean includeContact) {
        boolean contactVisible = includeContact
                && (viewerRole != null || page.getState().isPublic());
        return new PageView(
                page.getId(),
                page.getSlug(),
                page.getName(),
                page.getCategory(),
                page.getDescription(),
                page.getOwnerUserId(),
                page.getAvatarMediaId(),
                page.getCoverMediaId(),
                contactVisible ? page.getContactEmail() : null,
                contactVisible ? page.getContactPhone() : null,
                contactVisible ? page.getContactAddress() : null,
                page.getWebsiteUrl(),
                page.getCtaType(),
                page.getCtaUrl(),
                page.getState(),
                page.isVerified(),
                followerCount,
                viewerRole,
                viewerFollows,
                canPublish,
                page.getCreatedAt());
    }

    private static UUID viewerIdOf(NexoraPrincipal viewer) {
        return viewer == null || viewer.isAnonymous() ? null : viewer.userId();
    }
}
