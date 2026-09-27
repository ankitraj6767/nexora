package com.nexora.users.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.web.RequestContext;
import com.nexora.users.domain.DataRequestAdminService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * Export and deletion requests, for staff ({@code admin:data-request:execute}: TRUST_SAFETY_ADMIN, ADMIN,
 * SUPER_ADMIN). Lifecycle only, never content. Each write needs {@code X-Nexora-Justification}.
 */
@RestController
@RequestMapping("/api/v1/admin/data-requests")
public class DataRequestAdminController {

    private final DataRequestAdminService requests;

    public DataRequestAdminController(DataRequestAdminService requests) {
        this.requests = requests;
    }

    /**
     * @param type   EXPORT, DELETION, CORRECTION, RESTRICTION or OBJECTION
     * @param status RECEIVED, VERIFIED, IN_PROGRESS, COMPLETED, PARTIALLY_FULFILLED, REJECTED or CANCELLED
     */
    @GetMapping
    @RequiresPermission(value = Permission.ADMIN_DATA_REQUEST_EXECUTE, audited = true)
    public Page<DataRequestAdminService.View> list(
            @RequestParam(name = "type", required = false) String type,
            @RequestParam(name = "status", required = false) String status,
            @RequestParam(name = "userId", required = false) UUID userId,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return requests.list(CurrentPrincipal.require(), type, status, userId, cursor, limit);
    }

    @GetMapping("/{requestId}")
    @RequiresPermission(value = Permission.ADMIN_DATA_REQUEST_EXECUTE, audited = true)
    public DataRequestAdminService.View read(@PathVariable UUID requestId) {
        return requests.read(requestId);
    }

    /** Cancels an export that has not started. Deletions are refused: only the holder can withdraw one. */
    @PostMapping("/{requestId}/cancel")
    @RequiresPermission(value = Permission.ADMIN_DATA_REQUEST_EXECUTE, requiresJustification = true, audited = true)
    public DataRequestAdminService.View cancel(@PathVariable UUID requestId,
                                               @RequestHeader(RequestContext.HEADER_JUSTIFICATION) String reason) {
        return requests.cancel(CurrentPrincipal.require(), requestId, reason);
    }

    /** Ends a verified deletion's grace period now, at the account holder's request. */
    @PostMapping("/{requestId}/expedite")
    @RequiresPermission(value = Permission.ADMIN_DATA_REQUEST_EXECUTE, stepUpMinutes = 15,
            requiresJustification = true, audited = true)
    public DataRequestAdminService.View expedite(@PathVariable UUID requestId,
                                                 @RequestHeader(RequestContext.HEADER_JUSTIFICATION) String reason) {
        return requests.expedite(CurrentPrincipal.require(), requestId, reason);
    }

    /** Puts a failed or stalled request back in the queue. */
    @PostMapping("/{requestId}/rerun")
    @RequiresPermission(value = Permission.ADMIN_DATA_REQUEST_EXECUTE, requiresJustification = true, audited = true)
    public DataRequestAdminService.View rerun(@PathVariable UUID requestId,
                                              @RequestHeader(RequestContext.HEADER_JUSTIFICATION) String reason) {
        return requests.rerun(CurrentPrincipal.require(), requestId, reason);
    }
}
