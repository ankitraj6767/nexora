package com.nexora.pages.web;

import com.nexora.pages.api.PageView;
import com.nexora.pages.domain.PageService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * The staff side of page verification.
 *
 * <h2>A separate controller from {@link PageController}, deliberately</h2>
 * Split by audience rather than by resource, the same way {@code communities} splits its four controllers. Every
 * route here requires {@code pages:verification:decide:any}, which no product role holds — so the authorization
 * story of this file is one sentence, and a route added to it cannot accidentally inherit a page-admin gate.
 *
 * <p>Mounted under {@code /admin} for the same reason: the path makes the audience obvious in a log line and in a
 * route inventory, and it keeps the staff console's base URL distinct from the product API's.
 */
@RestController
@RequestMapping("/api/v1/admin")
public class PageVerificationAdminController {

    private final PageService pages;

    public PageVerificationAdminController(PageService pages) {
        this.pages = pages;
    }

    /** The review queue, oldest first — the only defensible order for a queue somebody has to clear. */
    @GetMapping("/page-verifications")
    @RequiresPermission(Permission.PAGES_VERIFICATION_DECIDE_ANY)
    public List<PageService.VerificationRequestView> queue(
            @RequestParam(name = "limit", required = false, defaultValue = "50") int limit) {
        return pages.verificationQueue(limit);
    }

    /**
     * Approves or rejects.
     *
     * <p>A note is required for a rejection and optional for an approval. That asymmetry is enforced in the
     * entity rather than here, so it holds for any future caller: a rejection with no reason is one the requester
     * cannot act on, so they resubmit and the queue grows.
     */
    @PostMapping("/page-verifications/{requestId}/decision")
    @RequiresPermission(value = Permission.PAGES_VERIFICATION_DECIDE_ANY,
            requiresJustification = true, audited = true)
    public PageService.VerificationRequestView decide(@PathVariable UUID requestId,
                                                      @Valid @RequestBody DecisionRequest request) {
        return pages.decideVerification(CurrentPrincipal.require(), requestId,
                Boolean.TRUE.equals(request.approve()), request.note());
    }

    /**
     * Revokes a badge.
     *
     * <p>Separate from rejecting a request because it acts on the page rather than on a request: a verified page
     * found to be impersonating somebody has no pending request to reject.
     */
    @PostMapping("/pages/{pageId}/verification/revoke")
    @RequiresPermission(value = Permission.PAGES_VERIFICATION_DECIDE_ANY,
            requiresJustification = true, audited = true)
    public PageView revoke(@PathVariable UUID pageId) {
        return pages.revokeVerification(CurrentPrincipal.require(), pageId);
    }

    /** @param note required when {@code approve} is false */
    public record DecisionRequest(@NotNull Boolean approve, @Size(max = 1000) String note) {
    }
}
