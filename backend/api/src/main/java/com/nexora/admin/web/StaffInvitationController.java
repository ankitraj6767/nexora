package com.nexora.admin.web;

import com.nexora.admin.domain.StaffAccountService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The invitee's half of a staff invitation.
 *
 * <p>Outside {@code /admin} because the caller is not staff yet. Gated on {@code users:account:read:own}, which every
 * account holds: what authorises the grant is not a permission but the token together with the account's own verified
 * email and the factor its session carries, all checked by {@code StaffAccountService.accept}. Nothing here grants a
 * staff capability by itself, and nothing reads another account.
 */
@RestController
@RequestMapping("/api/v1/staff/invitations")
public class StaffInvitationController {

    private final StaffAccountService staffAccounts;

    public StaffInvitationController(StaffAccountService staffAccounts) {
        this.staffAccounts = staffAccounts;
    }

    /** Accepts an invitation on the caller's own account. {@code 404} for any token that is not theirs and open. */
    @PostMapping("/accept")
    @RequiresPermission(value = Permission.USERS_ACCOUNT_READ_OWN, audited = true)
    public StaffAccountService.AcceptResult accept(@Valid @RequestBody AcceptRequest request) {
        return staffAccounts.accept(CurrentPrincipal.require(), request.token());
    }

    public record AcceptRequest(@NotBlank @Size(max = 200) String token) {
        /** Never prints the token. */
        @Override
        public String toString() {
            return "AcceptRequest[token withheld]";
        }
    }
}
