package com.nexora.communities.web;

import com.nexora.communities.api.CommunityAnnouncementView;
import com.nexora.communities.api.CommunityRuleView;
import com.nexora.communities.api.CommunityView;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.domain.CommunityContentService;
import com.nexora.communities.domain.CommunityEntity;
import com.nexora.communities.domain.CommunityService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Communities: creating them, finding them, and the content that belongs to the container itself.
 *
 * <p>Membership is on {@link CommunityMembershipController}, moderation on
 * {@link CommunityModerationController}, invitations on {@link CommunityInviteController}. Split by audience
 * rather than by table, so the authorization story of each file is one sentence.
 *
 * <h2>Reads are anonymous where the community is public, and no lower</h2>
 * A shared link to a public community has to open without an account, the same way a public post does. The gate
 * runs identically for an anonymous and an authenticated caller: a {@code PRIVATE} community answers {@code 404}
 * to both unless the caller is a member, and a {@code RESTRICTED} one shows its shell and refuses its contents.
 * Anonymous means unauthenticated, not unguarded.
 *
 * <h2>Posting into a community is not implemented, and there is no endpoint pretending otherwise</h2>
 * {@code posts_post.community_id} exists in the schema and nothing writes it. Wiring it needs a migration and a
 * documented change to the closed audience set in {@code CANONICAL_DECISIONS.md} §4. Announcements are the
 * community's own content in the meantime, and they are real — see {@code TODO.md} for the open item.
 */
@RestController
@RequestMapping("/api/v1")
public class CommunityController {

    private final CommunityService communities;
    private final CommunityContentService content;

    public CommunityController(CommunityService communities, CommunityContentService content) {
        this.communities = communities;
        this.content = content;
    }

    // ------------------------------------------------------------------ discovery

    /**
     * The largest public and restricted communities, optionally within one category.
     *
     * <p>Quarantined and private communities are excluded in the query rather than filtered afterwards, so a page
     * cannot come back silently short.
     */
    @GetMapping("/communities")
    @PermitAnonymous(reason = "Community discovery over public and restricted communities. PRIVATE and "
            + "quarantined communities are excluded by the query itself, and each card's viewer state is "
            + "resolved per caller, so an anonymous reader sees the same set with no membership context.",
            enrichedWhenAuthenticated = true)
    public Page<CommunityView> discover(
            @RequestParam(name = "category", required = false) String category,
            @RequestParam(name = "limit", required = false) Integer limit,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return communities.discover(CurrentPrincipal.get(), category, limit, cursor);
    }

    /**
     * Community search over name, description and slug prefix.
     *
     * <p>Consumes the same read budget as the rest of search, because the risk here is volume rather than
     * capability — community search is a way to enumerate communities, and the bound belongs on the traffic.
     */
    @GetMapping("/communities/search")
    @PermitAnonymous(reason = "Search over the same candidate set discovery uses. The index excludes PRIVATE "
            + "communities at index time, so a private community cannot be found by guessing words in its "
            + "description. Consumes the shared search budget, so it is not a cheaper way to enumerate.",
            enrichedWhenAuthenticated = true)
    public List<CommunityView> search(@RequestParam("q") String query,
                                      @RequestParam(name = "limit", required = false) Integer limit) {
        return communities.search(CurrentPrincipal.get(), query, limit);
    }

    /** The caller's own communities. */
    @GetMapping("/communities/mine")
    @RequiresPermission(Permission.COMMUNITIES_COMMUNITY_READ)
    public Page<CommunityView> mine(@RequestParam(name = "limit", required = false) Integer limit,
                                    @RequestParam(name = "cursor", required = false) String cursor) {
        return communities.mine(CurrentPrincipal.require(), limit, cursor);
    }

    // ------------------------------------------------------------------ one community

    @GetMapping("/communities/{communityId}")
    @PermitAnonymous(reason = "A shared link to a public community must open without an account. The gate runs "
            + "identically for anonymous and authenticated callers; a PRIVATE community returns 404, "
            + "indistinguishable from one that does not exist.",
            enrichedWhenAuthenticated = true)
    public CommunityView get(@PathVariable UUID communityId) {
        return communities.get(CurrentPrincipal.get(), communityId);
    }

    /**
     * By slug, which is the form that appears in a link somebody shares.
     *
     * <p>A separate route rather than a polymorphic path segment, because {@code /communities/{x}} accepting
     * either would make an invalid UUID silently mean "try it as a slug" — and a slug that happened to parse as a
     * UUID would resolve to the wrong thing.
     */
    @GetMapping("/communities/by-slug/{slug}")
    @PermitAnonymous(reason = "Slug addressing for the same read as /communities/{communityId}, with the same "
            + "gate. A PRIVATE community's slug returns 404 to a non-member, so guessing one is "
            + "indistinguishable from guessing an unregistered address.",
            enrichedWhenAuthenticated = true)
    public CommunityView getBySlug(@PathVariable String slug) {
        return communities.getBySlug(CurrentPrincipal.get(), slug);
    }

    @PostMapping("/communities")
    @RequiresPermission(Permission.COMMUNITIES_COMMUNITY_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public CommunityView create(@Valid @RequestBody CreateCommunityRequest request) {
        return communities.create(CurrentPrincipal.require(), new CommunityService.CreateCommand(
                request.slug(), request.name(), request.description(), request.visibility(),
                request.category(), Boolean.TRUE.equals(request.approvalRequired()),
                Boolean.TRUE.equals(request.postApprovalRequired()),
                request.memberInviteEnabled() == null || request.memberInviteEnabled()));
    }

    /**
     * Changes presentation and settings. Owner only.
     *
     * <p>Every field is optional and null means "leave it". The slug is deliberately absent: changing it would
     * break every link anybody has shared, and the old address would either 404 or become claimable by somebody
     * else.
     */
    @PatchMapping("/communities/{communityId}")
    @RequiresPermission(Permission.COMMUNITIES_COMMUNITY_UPDATE_OWNER)
    public CommunityView update(@PathVariable UUID communityId,
                                @Valid @RequestBody UpdateCommunityRequest request) {
        return communities.update(CurrentPrincipal.require(), communityId,
                new CommunityService.UpdateCommand(
                        request.name(), request.description(), request.category(), request.visibility(),
                        request.approvalRequired(), request.postApprovalRequired(),
                        request.memberInviteEnabled(), request.avatarMediaId(),
                        request.coverMediaId()));
    }

    /**
     * Hands the community to another member. Owner only.
     *
     * <p>Separate from the general update because it is not a setting: it changes who can perform every other
     * owner action, and burying it in a PATCH body would make it possible to do accidentally.
     */
    @PostMapping("/communities/{communityId}/owner")
    @RequiresPermission(Permission.COMMUNITIES_ROLE_ASSIGN_OWNER)
    public CommunityView transferOwnership(@PathVariable UUID communityId,
                                           @Valid @RequestBody TransferOwnershipRequest request) {
        return communities.transferOwnership(CurrentPrincipal.require(), communityId,
                request.newOwnerId());
    }

    /**
     * Closes the community. Owner only.
     *
     * <p>Soft delete. The slug is not released — reusing it would let somebody claim the address of a community
     * people already hold links to — and the moderation log survives the appeal window.
     */
    @DeleteMapping("/communities/{communityId}")
    @RequiresPermission(Permission.COMMUNITIES_COMMUNITY_DELETE_OWNER)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void close(@PathVariable UUID communityId) {
        communities.close(CurrentPrincipal.require(), communityId);
    }

    // ------------------------------------------------------------------ rules

    /**
     * A community's rules.
     *
     * <p>Readable by anybody who can see the community, including a non-member of a {@code RESTRICTED} one. The
     * rules are the terms of joining; putting them behind membership would mean every member accepted terms they
     * could not read.
     */
    @GetMapping("/communities/{communityId}/rules")
    @PermitAnonymous(reason = "Rules are the terms somebody agrees to by joining, so they are readable "
            + "wherever the community is. A PRIVATE community's rules are unreachable because the community "
            + "itself returns 404 first.",
            enrichedWhenAuthenticated = true)
    public List<CommunityRuleView> rules(@PathVariable UUID communityId) {
        return content.rules(CurrentPrincipal.get(), communityId);
    }

    @PostMapping("/communities/{communityId}/rules")
    @RequiresPermission(Permission.COMMUNITIES_RULE_WRITE_MODERATOR)
    @ResponseStatus(HttpStatus.CREATED)
    public CommunityRuleView addRule(@PathVariable UUID communityId,
                                     @Valid @RequestBody RuleRequest request) {
        return content.addRule(CurrentPrincipal.require(), communityId, request.title(),
                request.description());
    }

    @PatchMapping("/communities/{communityId}/rules/{ruleId}")
    @RequiresPermission(Permission.COMMUNITIES_RULE_WRITE_MODERATOR)
    public CommunityRuleView updateRule(@PathVariable UUID communityId, @PathVariable UUID ruleId,
                                        @RequestBody RuleRequest request) {
        return content.updateRule(CurrentPrincipal.require(), communityId, ruleId, request.title(),
                request.description());
    }

    /**
     * Removes a rule.
     *
     * <p>The remaining rules are not renumbered, because past decisions cite them by position — renumbering would
     * make a decision that said "removed under rule 3" point at a different rule.
     */
    @DeleteMapping("/communities/{communityId}/rules/{ruleId}")
    @RequiresPermission(Permission.COMMUNITIES_RULE_WRITE_MODERATOR)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeRule(@PathVariable UUID communityId, @PathVariable UUID ruleId) {
        content.removeRule(CurrentPrincipal.require(), communityId, ruleId);
    }

    // ------------------------------------------------------------------ announcements

    /** Announcements, newest first. Requires content access, so members-only for a restricted community. */
    @GetMapping("/communities/{communityId}/announcements")
    @PermitAnonymous(reason = "Announcements are community content, so this needs content access: readable "
            + "anonymously for a PUBLIC community and refused with 403 to a non-member of a RESTRICTED one. "
            + "A PRIVATE community returns 404 before this is reached.",
            enrichedWhenAuthenticated = true)
    public List<CommunityAnnouncementView> announcements(
            @PathVariable UUID communityId,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return content.announcements(CurrentPrincipal.get(), communityId, limit);
    }

    @PostMapping("/communities/{communityId}/announcements")
    @RequiresPermission(Permission.COMMUNITIES_POST_MODERATE_MODERATOR)
    @ResponseStatus(HttpStatus.CREATED)
    public CommunityAnnouncementView announce(@PathVariable UUID communityId,
                                              @Valid @RequestBody AnnouncementRequest request) {
        return content.announce(CurrentPrincipal.require(), communityId, request.body(),
                request.pinnedUntil());
    }

    @DeleteMapping("/communities/{communityId}/announcements/{announcementId}")
    @RequiresPermission(Permission.COMMUNITIES_POST_MODERATE_MODERATOR)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeAnnouncement(@PathVariable UUID communityId,
                                   @PathVariable UUID announcementId) {
        content.removeAnnouncement(CurrentPrincipal.require(), communityId, announcementId);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param visibility          defaults to {@code PUBLIC}
     * @param approvalRequired    forced on for a {@code PRIVATE} community regardless of what is sent
     * @param memberInviteEnabled defaults to true
     */
    public record CreateCommunityRequest(
            @NotBlank @Size(min = 3, max = 60) String slug,
            @NotBlank @Size(min = 1, max = CommunityEntity.NAME_MAX) String name,
            @Size(max = CommunityEntity.DESCRIPTION_MAX) String description,
            CommunityVisibility visibility,
            @Size(max = 48) String category,
            Boolean approvalRequired,
            Boolean postApprovalRequired,
            Boolean memberInviteEnabled
    ) {
    }

    /** Null means "leave it alone", never "clear it". */
    public record UpdateCommunityRequest(
            @Size(min = 1, max = CommunityEntity.NAME_MAX) String name,
            @Size(max = CommunityEntity.DESCRIPTION_MAX) String description,
            @Size(max = 48) String category,
            CommunityVisibility visibility,
            Boolean approvalRequired,
            Boolean postApprovalRequired,
            Boolean memberInviteEnabled,
            UUID avatarMediaId,
            UUID coverMediaId
    ) {
    }

    public record TransferOwnershipRequest(@NotNull UUID newOwnerId) {
    }

    /** {@code title} is optional on a PATCH and required on a POST; the service enforces the difference. */
    public record RuleRequest(
            @Size(max = 160) String title,
            @Size(max = 1000) String description
    ) {
    }

    /** @param pinnedUntil null pins it until a moderator removes it */
    public record AnnouncementRequest(
            @NotBlank @Size(max = 2000) String body,
            Instant pinnedUntil
    ) {
    }
}
