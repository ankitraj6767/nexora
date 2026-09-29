package com.nexora.pages.web;

import com.nexora.pages.api.PageInsights;
import com.nexora.pages.api.PageMemberView;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.pages.api.PageView;
import com.nexora.pages.domain.PageEntity;
import com.nexora.pages.domain.PageInsightsService;
import com.nexora.pages.domain.PageService;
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

import java.util.List;
import java.util.UUID;

/**
 * Pages: creating them, finding them, following them, and administering them.
 *
 * <h2>Reads are anonymous where the page is published, and no lower</h2>
 * A shared link to a business page has to open without an account, the same way a public post does. The gate runs
 * identically for an anonymous and an authenticated caller: a {@code DRAFT} page answers {@code 404} to both
 * unless the caller holds a role, so an unlaunched brand is indistinguishable from an unclaimed slug.
 *
 * <p>The role roster, the insights and the verification history are not anonymous and are not public: they are
 * gated on holding a role, which is a container-scoped decision {@code PageAuthority} makes.
 */
@RestController
@RequestMapping("/api/v1")
public class PageController {

    private final PageService pages;
    private final PageInsightsService insights;

    public PageController(PageService pages, PageInsightsService insights) {
        this.pages = pages;
        this.insights = insights;
    }

    // ------------------------------------------------------------------ discovery

    @GetMapping("/pages")
    @PermitAnonymous(reason = "Page discovery over published pages. DRAFT and UNPUBLISHED pages are excluded "
            + "by the query itself, and each card's viewer state is resolved per caller, so an anonymous "
            + "reader sees the same set with no follow context and no contact details.",
            enrichedWhenAuthenticated = true)
    public Page<PageView> discover(@RequestParam(name = "category", required = false) String category,
                                   @RequestParam(name = "limit", required = false) Integer limit,
                                   @RequestParam(name = "cursor", required = false) String cursor) {
        return pages.discover(CurrentPrincipal.get(), category, limit, cursor);
    }

    @GetMapping("/pages/search")
    @PermitAnonymous(reason = "Search over the same candidate set discovery uses. The index is partial on "
            + "state = 'PUBLISHED', so a draft page cannot be found by guessing words in its description. "
            + "Consumes the shared search budget, so it is not a cheaper way to enumerate.",
            enrichedWhenAuthenticated = true)
    public List<PageView> search(@RequestParam("q") String query,
                                 @RequestParam(name = "limit", required = false) Integer limit) {
        return pages.search(CurrentPrincipal.get(), query, limit);
    }

    /** Pages the caller holds a role on. Includes drafts, which is the point of the surface. */
    @GetMapping("/pages/mine")
    @RequiresPermission(Permission.PAGES_PAGE_READ)
    public Page<PageView> mine(@RequestParam(name = "limit", required = false) Integer limit,
                               @RequestParam(name = "cursor", required = false) String cursor) {
        return pages.mine(CurrentPrincipal.require(), limit, cursor);
    }

    @GetMapping("/pages/following")
    @RequiresPermission(Permission.PAGES_PAGE_READ)
    public Page<PageView> following(@RequestParam(name = "limit", required = false) Integer limit,
                                    @RequestParam(name = "cursor", required = false) String cursor) {
        return pages.following(CurrentPrincipal.require(), limit, cursor);
    }

    // ------------------------------------------------------------------ one page

    @GetMapping("/pages/{pageId}")
    @PermitAnonymous(reason = "A shared link to a published page must open without an account. A DRAFT page "
            + "returns 404, indistinguishable from a slug nobody has claimed — which matters because a "
            + "403 there would confirm an unlaunched brand exists.",
            enrichedWhenAuthenticated = true)
    public PageView get(@PathVariable UUID pageId) {
        return pages.get(CurrentPrincipal.get(), pageId);
    }

    /**
     * By slug, which is the form that appears in a link somebody shares.
     *
     * <p>A separate route rather than a polymorphic path segment, because {@code /pages/{x}} accepting either
     * would make an invalid UUID silently mean "try it as a slug" — and a slug that happened to parse as a UUID
     * would resolve to the wrong thing.
     */
    @GetMapping("/pages/by-slug/{slug}")
    @PermitAnonymous(reason = "Slug addressing for the same read as /pages/{pageId}, with the same gate.",
            enrichedWhenAuthenticated = true)
    public PageView getBySlug(@PathVariable String slug) {
        return pages.getBySlug(CurrentPrincipal.get(), slug);
    }

    @PostMapping("/pages")
    @RequiresPermission(Permission.PAGES_PAGE_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public PageView create(@Valid @RequestBody CreatePageRequest request) {
        return pages.create(CurrentPrincipal.require(), new PageService.CreateCommand(
                request.slug(), request.name(), request.category(), request.description()));
    }

    /** Null means "leave it alone"; an empty string clears the field. The slug is deliberately not updatable. */
    @PatchMapping("/pages/{pageId}")
    @RequiresPermission(Permission.PAGES_PAGE_UPDATE_ADMIN)
    public PageView update(@PathVariable UUID pageId,
                           @Valid @RequestBody UpdatePageRequest request) {
        return pages.update(CurrentPrincipal.require(), pageId, new PageService.UpdateCommand(
                request.name(), request.description(), request.category(), request.contactEmail(),
                request.contactPhone(), request.websiteUrl(), request.ctaType(), request.ctaUrl(),
                request.avatarMediaId(), request.coverMediaId(), request.contactAddress()));
    }

    /**
     * Publishes or unpublishes.
     *
     * <p>Separate from the general update because it is not a setting: it decides whether the page exists as far
     * as everybody else is concerned, and burying it in a PATCH body would make it possible to do accidentally.
     */
    @PostMapping("/pages/{pageId}/state")
    @RequiresPermission(Permission.PAGES_PAGE_UPDATE_ADMIN)
    public PageView setState(@PathVariable UUID pageId,
                             @Valid @RequestBody StateRequest request) {
        return pages.setState(CurrentPrincipal.require(), pageId, request.state());
    }

    /**
     * Hands the page to another admin. Owner only.
     *
     * <p>Separate from the general update for the same reason as the state change: it decides who can perform
     * every other action.
     */
    @PostMapping("/pages/{pageId}/owner")
    @RequiresPermission(Permission.PAGES_ROLE_ASSIGN_ADMIN)
    public PageView transferOwnership(@PathVariable UUID pageId,
                                      @Valid @RequestBody TransferOwnershipRequest request) {
        return pages.transferOwnership(CurrentPrincipal.require(), pageId, request.newOwnerId());
    }

    @DeleteMapping("/pages/{pageId}")
    @RequiresPermission(Permission.PAGES_PAGE_DELETE_ADMIN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID pageId) {
        pages.delete(CurrentPrincipal.require(), pageId);
    }

    // ------------------------------------------------------------------ followers

    @PostMapping("/pages/{pageId}/followers")
    @RequiresPermission(Permission.PAGES_PAGE_READ)
    public PageView follow(@PathVariable UUID pageId) {
        return pages.follow(CurrentPrincipal.require(), pageId);
    }

    @DeleteMapping("/pages/{pageId}/followers")
    @RequiresPermission(Permission.PAGES_PAGE_READ)
    public PageView unfollow(@PathVariable UUID pageId) {
        return pages.unfollow(CurrentPrincipal.require(), pageId);
    }

    // ------------------------------------------------------------------ roles

    /** The role roster. Role holders only — including {@code ANALYST}, who can see who else can act. */
    @GetMapping("/pages/{pageId}/roles")
    @RequiresPermission(Permission.PAGES_ROLE_ASSIGN_ADMIN)
    public List<PageMemberView> roster(@PathVariable UUID pageId) {
        return pages.roster(CurrentPrincipal.require(), pageId);
    }

    @PostMapping("/pages/{pageId}/roles")
    @RequiresPermission(Permission.PAGES_ROLE_ASSIGN_ADMIN)
    public List<PageMemberView> assignRole(@PathVariable UUID pageId,
                                           @Valid @RequestBody AssignRoleRequest request) {
        return pages.assignRole(CurrentPrincipal.require(), pageId, request.userId(), request.role());
    }

    @DeleteMapping("/pages/{pageId}/roles/{userId}")
    @RequiresPermission(Permission.PAGES_ROLE_ASSIGN_ADMIN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeRole(@PathVariable UUID pageId, @PathVariable UUID userId) {
        pages.removeRole(CurrentPrincipal.require(), pageId, userId);
    }

    // ------------------------------------------------------------------ insights

    /**
     * Follower growth. Any role holder, including {@code ANALYST}.
     *
     * <p>Gross additions only: unfollowing deletes the row, so churn is not derivable from the schema.
     * {@link PageInsights#netGrowthOnly} carries that on the wire so a client labels the chart honestly rather
     * than hardcoding the caveat.
     */
    @GetMapping("/pages/{pageId}/insights")
    @RequiresPermission(Permission.PAGES_INSIGHTS_READ_ADMIN)
    public PageInsights insights(@PathVariable UUID pageId,
                                 @RequestParam(name = "days", required = false) Integer days) {
        return insights.forPage(CurrentPrincipal.require(), pageId,
                PageInsightsService.clampWindow(days));
    }

    /**
     * Recomputes the follower count from the follower rows and reports the drift.
     *
     * <p>Admin only, and it reports rather than silently fixing: the counter is advanced by targeted increments,
     * so drift means a bug or a manual write, and correcting it without saying so removes the only evidence.
     */
    @PostMapping("/pages/{pageId}/insights/reconcile")
    @RequiresPermission(Permission.PAGES_PAGE_UPDATE_ADMIN)
    public ReconcileReceipt reconcile(@PathVariable UUID pageId) {
        int drift = insights.reconcileFollowerCount(CurrentPrincipal.require(), pageId);
        return new ReconcileReceipt(drift, drift == 0);
    }

    // ------------------------------------------------------------------ verification

    @PostMapping("/pages/{pageId}/verification")
    @RequiresPermission(Permission.PAGES_VERIFICATION_REQUEST_ADMIN)
    @ResponseStatus(HttpStatus.CREATED)
    public PageService.VerificationRequestView requestVerification(
            @PathVariable UUID pageId,
            @Valid @RequestBody VerificationRequest request) {
        return pages.requestVerification(CurrentPrincipal.require(), pageId, request.evidence());
    }

    @GetMapping("/pages/{pageId}/verification")
    @RequiresPermission(Permission.PAGES_VERIFICATION_REQUEST_ADMIN)
    public List<PageService.VerificationRequestView> verificationHistory(@PathVariable UUID pageId) {
        return pages.verificationHistory(CurrentPrincipal.require(), pageId);
    }

    // ------------------------------------------------------------------ payloads

    public record CreatePageRequest(
            @NotBlank @Size(min = 3, max = 60) String slug,
            @NotBlank @Size(min = 1, max = PageEntity.NAME_MAX) String name,
            @NotBlank @Size(max = PageEntity.CATEGORY_MAX) String category,
            @Size(max = PageEntity.DESCRIPTION_MAX) String description
    ) {
    }

    /** Null means "leave it alone"; an empty string clears the field. */
    public record UpdatePageRequest(
            @Size(min = 1, max = PageEntity.NAME_MAX) String name,
            @Size(max = PageEntity.DESCRIPTION_MAX) String description,
            @Size(max = PageEntity.CATEGORY_MAX) String category,
            @Size(max = 320) String contactEmail,
            @Size(max = 20) String contactPhone,
            @Size(max = 500) String websiteUrl,
            /** One of LEARN_MORE, SHOP_NOW, SIGN_UP, CONTACT_US, BOOK_NOW, DOWNLOAD, WATCH_VIDEO, CALL, EMAIL. */
            @Size(max = 32) String ctaType,
            /** Required for every type but CALL and EMAIL, and must be https. */
            @Size(max = 500) String ctaUrl,
            UUID avatarMediaId,
            UUID coverMediaId,
            @Size(max = 300) String contactAddress
    ) {
    }

    public record StateRequest(@NotNull PageState state) {
    }

    public record TransferOwnershipRequest(@NotNull UUID newOwnerId) {
    }

    public record AssignRoleRequest(@NotNull UUID userId, @NotNull PageRole role) {
    }

    /** @param evidence up to 10 references — links or media ids the requester already controls */
    public record VerificationRequest(@Size(max = 10) List<@Size(max = 500) String> evidence) {
    }

    /** @param alreadyCorrect true when there was no drift, so a client can say "nothing to fix" */
    public record ReconcileReceipt(int drift, boolean alreadyCorrect) {
    }
}
