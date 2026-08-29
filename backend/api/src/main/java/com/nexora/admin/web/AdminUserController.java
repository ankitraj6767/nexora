package com.nexora.admin.web;

import com.nexora.admin.domain.AdminUserService;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.DeleteMapping;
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
 * Administrative account operations.
 *
 * <h2>The whole {@code admin} namespace was unreachable before this</h2>
 * Thirteen {@code admin:*} permissions were catalogued in {@code Permission} and granted to roles in
 * {@code RolePermissions}, and not one of them was referenced by a single route. The RBAC matrix described
 * a capability that no request could exercise — so an {@code ADMIN} could authenticate and had nothing to
 * do, and a support agent holding {@code admin:user:search} could not search for a user.
 *
 * <h2>Reads here are wider than any product surface, on purpose</h2>
 * {@code GET /users} returns accounts in every state, including banned and deleted ones, because the
 * accounts an administrator needs are disproportionately those. That is precisely the enumeration
 * capability {@code THREAT_MODEL.md} T-15 exists to deny to everyone else, which is why it sits behind
 * {@code admin:user:search} — held by no product role — and why the search requires a term rather than
 * offering an unfiltered list.
 *
 * <h2>Contact details are a separate route with a separate permission and a justification</h2>
 * They are not a field on the account read. Folding them in would mean every page view fetched the one
 * piece of data most likely to be looked up for an unstated reason, and would make the audit trail useless
 * by recording an access on every screen load.
 */
@RestController
@RequestMapping("/api/v1/admin/users")
public class AdminUserController {

    private final AdminUserService users;

    public AdminUserController(AdminUserService users) {
        this.users = users;
    }

    /**
     * Searches accounts.
     *
     * @param q     handle or display-name fragment, at least two characters
     * @param state optional account-state filter
     * @param before keyset cursor: the {@code userId} of the last row of the previous page
     */
    @GetMapping
    @RequiresPermission(Permission.ADMIN_USER_SEARCH)
    public List<AccountAdministration.AdminAccount> search(
            @RequestParam("q") String q,
            @RequestParam(name = "state", required = false) NexoraPrincipal.AccountState state,
            @RequestParam(name = "before", required = false) UUID before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return users.search(q, state, before, limit);
    }

    /** One account, with its role grants and live sessions. */
    @GetMapping("/{userId}")
    @RequiresPermission(value = Permission.ADMIN_USER_READ, audited = true)
    public AdminUserService.AccountDetail read(@PathVariable UUID userId) {
        return users.read(userId);
    }

    /**
     * The account's contact details.
     *
     * <p>Requires a justification header of at least twenty characters, enforced by the interceptor before
     * this method runs, and writes an audit row naming the field read. The justification is not a formality:
     * it is the field an investigation reads when asking why somebody looked up an address.
     */
    @GetMapping("/{userId}/contact")
    @RequiresPermission(value = Permission.ADMIN_USER_CONTACT_READ_CASE,
            requiresJustification = true, audited = true)
    public AdminUserService.ContactDetails contact(
            @PathVariable UUID userId,
            @org.springframework.web.bind.annotation.RequestHeader(
                    com.nexora.platform.web.RequestContext.HEADER_JUSTIFICATION) String justification) {
        return users.readContact(CurrentPrincipal.require(), userId, justification);
    }

    /**
     * Moves an account to a new state.
     *
     * <p>Step-up protected. An administrator whose session was opened an hour ago and left unattended
     * should not be able to ban an account without re-asserting a factor — this is the highest-impact
     * irreversible-feeling action in the module.
     */
    @PostMapping("/{userId}/state")
    @RequiresPermission(value = Permission.ADMIN_USER_STATE_WRITE, stepUpMinutes = 15,
            requiresJustification = true, audited = true)
    public AccountAdministration.AdminAccount changeState(
            @PathVariable UUID userId,
            @Valid @RequestBody ChangeStateRequest request) {
        return users.changeState(CurrentPrincipal.require(), userId, request.state(),
                request.reason());
    }

    /** Ends one of the account's sessions. */
    @DeleteMapping("/{userId}/sessions/{sessionId}")
    @RequiresPermission(value = Permission.SECURITY_SESSION_REVOKE_ANY, audited = true)
    public SessionsEndedResponse revokeSession(@PathVariable UUID userId,
                                               @PathVariable UUID sessionId,
                                               @RequestParam(name = "reason", required = false)
                                               String reason) {
        users.revokeSession(CurrentPrincipal.require(), userId, sessionId,
                reason == null || reason.isBlank() ? "ADMIN_REVOKE" : reason);
        return new SessionsEndedResponse(1);
    }

    /**
     * Ends every session on the account.
     *
     * <p>The account-takeover response. Not step-up protected, deliberately: this is the action somebody
     * takes while a user is on the phone saying their account has been stolen, and adding a factor prompt
     * between the report and the remedy costs minutes at the only moment they matter. It is fully audited
     * and it is reversible in the only sense that matters — the owner can sign in again.
     */
    @DeleteMapping("/{userId}/sessions")
    @RequiresPermission(value = Permission.SECURITY_SESSION_REVOKE_ANY,
            requiresJustification = true, audited = true)
    public SessionsEndedResponse revokeAllSessions(
            @PathVariable UUID userId,
            @org.springframework.web.bind.annotation.RequestHeader(
                    com.nexora.platform.web.RequestContext.HEADER_JUSTIFICATION) String justification) {
        return new SessionsEndedResponse(
                users.revokeAllSessions(CurrentPrincipal.require(), userId, justification));
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param state {@code ACTIVE}, {@code SUSPENDED}, {@code BANNED} or {@code DEACTIVATED}. Deletion is
     *              not settable here — it is a nine-step saga, and writing the state directly would mark
     *              an account deleted while all of its content remained
     * @param reason recorded in the audit trail. This is what the subject's appeal is answered against
     */
    public record ChangeStateRequest(
            @jakarta.validation.constraints.NotNull NexoraPrincipal.AccountState state,
            @NotBlank @Size(min = 10, max = 500) String reason
    ) {
    }

    public record SessionsEndedResponse(int sessionsEnded) {
    }
}
