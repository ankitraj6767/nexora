package com.nexora.admin.web;

import com.nexora.admin.domain.ApprovalService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.security.Role;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.UUID;

/**
 * Two-person approvals: requesting a gated action, and the second person's decision.
 *
 * <p>Requesting needs the permission the action itself needs ({@code admin:role:grant} for a role grant,
 * {@code admin:user:state:write} for a ban). Deciding needs {@code admin:approval:grant} <em>and</em> that same
 * action permission, so nobody approves what they could not have done — see {@code ApprovalService}.
 */
@RestController
@RequestMapping("/api/v1/admin/approvals")
public class ApprovalController {

    private final ApprovalService approvals;

    public ApprovalController(ApprovalService approvals) {
        this.approvals = approvals;
    }

    /** @param status PENDING, APPROVED, REJECTED, CANCELLED or EXPIRED */
    @GetMapping
    @RequiresPermission(value = {Permission.ADMIN_APPROVAL_GRANT, Permission.ADMIN_ROLE_GRANT,
            Permission.ADMIN_USER_STATE_WRITE}, mode = RequiresPermission.Mode.ANY)
    public Page<ApprovalService.View> list(@RequestParam(name = "status", required = false) String status,
                                           @RequestParam(name = "targetUserId", required = false) UUID targetUserId,
                                           @RequestParam(name = "cursor", required = false) String cursor,
                                           @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return approvals.list(CurrentPrincipal.require(), status, targetUserId, cursor, limit);
    }

    @GetMapping("/{approvalId}")
    @RequiresPermission(value = {Permission.ADMIN_APPROVAL_GRANT, Permission.ADMIN_ROLE_GRANT,
            Permission.ADMIN_USER_STATE_WRITE}, mode = RequiresPermission.Mode.ANY)
    public ApprovalService.View read(@PathVariable UUID approvalId) {
        return approvals.read(approvalId);
    }

    /** Requests a TRUST_SAFETY_ADMIN, ADMIN or SUPER_ADMIN grant. 24 hours for a second person to decide. */
    @PostMapping("/role-grants")
    @RequiresPermission(value = Permission.ADMIN_ROLE_GRANT, stepUpMinutes = 15, audited = true)
    @ResponseStatus(HttpStatus.CREATED)
    public ApprovalService.View requestRoleGrant(@Valid @RequestBody RoleGrantApprovalRequest request) {
        return approvals.requestRoleGrant(CurrentPrincipal.require(), request.targetUserId(), request.role(),
                request.expiresAt(), request.justification().strip());
    }

    /** Requests a ban from the console. Moderation bans use {@code /moderation/decisions/{id}/confirm} instead. */
    @PostMapping("/account-bans")
    @RequiresPermission(value = Permission.ADMIN_USER_STATE_WRITE, stepUpMinutes = 15, audited = true)
    @ResponseStatus(HttpStatus.CREATED)
    public ApprovalService.View requestBan(@Valid @RequestBody BanApprovalRequest request) {
        return approvals.requestBan(CurrentPrincipal.require(), request.targetUserId(), request.reason().strip());
    }

    /** Approves and executes, in one transaction. */
    @PostMapping("/{approvalId}/approve")
    @RequiresPermission(value = Permission.ADMIN_APPROVAL_GRANT, stepUpMinutes = 15, audited = true)
    public ApprovalService.View approve(@PathVariable UUID approvalId, @Valid @RequestBody DecisionRequest request) {
        NexoraPrincipal approver = CurrentPrincipal.require();
        return approvals.approve(approver, approvalId, request.note().strip());
    }

    @PostMapping("/{approvalId}/reject")
    @RequiresPermission(value = Permission.ADMIN_APPROVAL_GRANT, audited = true)
    public ApprovalService.View reject(@PathVariable UUID approvalId, @Valid @RequestBody DecisionRequest request) {
        return approvals.reject(CurrentPrincipal.require(), approvalId, request.note().strip());
    }

    /** The requester withdraws their own pending request. */
    @PostMapping("/{approvalId}/cancel")
    @RequiresPermission(value = {Permission.ADMIN_ROLE_GRANT, Permission.ADMIN_USER_STATE_WRITE},
            mode = RequiresPermission.Mode.ANY, audited = true)
    public ApprovalService.View cancel(@PathVariable UUID approvalId, @Valid @RequestBody DecisionRequest request) {
        return approvals.cancel(CurrentPrincipal.require(), approvalId, request.note().strip());
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param role      TRUST_SAFETY_ADMIN, ADMIN or SUPER_ADMIN. A typed enum, sanctioned in ApiSurfaceArchTest
     * @param expiresAt when the granted role lapses; required and ≤ 7 days for SUPER_ADMIN, ≤ 365 days otherwise
     */
    public record RoleGrantApprovalRequest(@NotNull UUID targetUserId,
                                           @NotNull Role role,
                                           Instant expiresAt,
                                           @NotBlank @Size(min = 10, max = 500) String justification) {
    }

    public record BanApprovalRequest(@NotNull UUID targetUserId,
                                     @NotBlank @Size(min = 10, max = 500) String reason) {
    }

    public record DecisionRequest(@NotBlank @Size(min = 3, max = 500) String note) {
    }
}
