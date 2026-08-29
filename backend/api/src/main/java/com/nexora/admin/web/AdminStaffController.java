package com.nexora.admin.web;

import com.nexora.admin.domain.StaffRoleService;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.identity.api.RolePermissionCatalogue;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.security.Role;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Staff roster and role management.
 *
 * <h2>Role grants were database-only before this</h2>
 * The only application code that ever wrote {@code identity_user_role} was registration, inserting
 * {@code USER}. Every staff role had to be granted with an {@code INSERT} by hand — which meant no
 * justification, no expiry, no grant ceiling, no audit row, and no principal-cache invalidation, so the
 * grant took effect whenever the cache happened to expire. The verification suites had to do exactly that
 * to test anything staff-related, which is the clearest possible sign the capability was missing.
 *
 * <h2>Two controls that only exist here</h2>
 * The <b>grant ceiling</b> — nobody may grant or revoke a role at or above their own rank — and the
 * <b>self-grant refusal</b>. Both live in {@code StaffRoleService} rather than in a guard, because a guard
 * may not read the request body and the role is a body field. Without the ceiling, {@code ADMIN} can grant
 * itself {@code SUPER_ADMIN} and the twelve-role separation of duties becomes one role.
 */
@RestController
@RequestMapping("/api/v1/admin")
public class AdminStaffController {

    private final StaffRoleService staff;

    public AdminStaffController(StaffRoleService staff) {
        this.staff = staff;
    }

    /**
     * Every account holding a role other than {@code USER}.
     *
     * <p>This is the periodic access review. It shows lapsed grants alongside live ones, because "who used
     * to have this" is half the question being asked.
     */
    @GetMapping("/staff")
    @RequiresPermission(value = Permission.ADMIN_STAFF_READ, audited = true)
    public List<AccountAdministration.StaffMember> roster() {
        return staff.roster();
    }

    /**
     * The role → permission table.
     *
     * <p>Held by every staff role, including {@code SUPPORT} and {@code ANALYST}. Publishing what a role can
     * do is not a disclosure worth restricting — the names are in the source — and a reviewer who cannot see
     * the consequence of a grant will approve one they did not intend.
     */
    @GetMapping("/permissions")
    @RequiresPermission(Permission.ADMIN_PERMISSION_READ)
    public List<RolePermissionCatalogue.RoleDescription> permissions() {
        return staff.permissionMatrix();
    }

    /** One account's role grants, including lapsed ones. */
    @GetMapping("/users/{userId}/roles")
    @RequiresPermission(Permission.ADMIN_STAFF_READ)
    public List<AccountAdministration.RoleGrant> grantsFor(@PathVariable UUID userId) {
        return staff.grantsFor(userId);
    }

    /**
     * Grants a role.
     *
     * <p>Step-up protected and justification-required. Granting a role is how somebody acquires the power to
     * do everything else in this module, so it is the single action most worth making deliberate.
     */
    @PostMapping("/users/{userId}/roles")
    @RequiresPermission(value = Permission.ADMIN_ROLE_GRANT, stepUpMinutes = 15,
            requiresJustification = true, audited = true)
    public AccountAdministration.RoleGrant grant(@PathVariable UUID userId,
                                                 @Valid @RequestBody GrantRequest request) {
        return staff.grant(CurrentPrincipal.require(), userId, request.role(), request.expiresAt(),
                request.justification());
    }

    /**
     * Revokes a role.
     *
     * <p>Not step-up protected, unlike granting. Removing access is the safe direction, and a factor prompt
     * between discovering that somebody should not have a role and removing it is a delay with no
     * corresponding risk. The ceiling still applies: revoking a role above your own would let an
     * {@code ADMIN} strip every {@code SUPER_ADMIN} and leave nobody able to undo it.
     */
    @DeleteMapping("/users/{userId}/roles/{role}")
    @RequiresPermission(value = Permission.ADMIN_ROLE_REVOKE, requiresJustification = true,
            audited = true)
    public RevokedResponse revoke(
            @PathVariable UUID userId,
            @PathVariable Role role,
            @RequestParam(name = "reason", required = false) String reason,
            @org.springframework.web.bind.annotation.RequestHeader(
                    com.nexora.platform.web.RequestContext.HEADER_JUSTIFICATION) String justification) {
        staff.revoke(CurrentPrincipal.require(), userId, role,
                reason == null || reason.isBlank() ? justification : reason);
        return new RevokedResponse(role, true);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param expiresAt null for a permanent grant. Permitted, and logged at {@code WARN} — a permanent
     *                  staff grant is exactly what an access review exists to find, and what survives
     *                  somebody changing team. Capped at 365 days when set
     * @param justification recorded on the grant row and in the audit trail
     */
    public record GrantRequest(
            @NotNull Role role,
            Instant expiresAt,
            @NotBlank @Size(min = 10, max = 500) String justification
    ) {
    }

    public record RevokedResponse(Role role, boolean revoked) {
    }
}
