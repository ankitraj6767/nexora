package com.nexora.admin.domain;

import com.nexora.admin.api.AdminAuditTrail;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.identity.api.RolePermissionCatalogue;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Granting and revoking staff roles.
 *
 * <h2>The grant ceiling</h2>
 * Nobody may grant a role at or above their own rank. Without that rule {@code ADMIN} can grant itself
 * {@code SUPER_ADMIN} and the twelve-role separation of duties collapses into one role — the whole
 * {@code RBAC_MATRIX} becomes advisory the moment one person can promote themselves out of it.
 *
 * <p>Enforced <b>here</b> and not in a {@code Guard}, deliberately. A guard is documented as never reading
 * the request body ({@code Guard}'s contract, so that a guard cannot depend on a payload that validation
 * has not run on yet) and the role being granted is naturally a body field. Putting the ceiling in a guard
 * would have meant moving the role into the URL to satisfy the mechanism, which is a worse API for the
 * sake of a rule that exists for a different reason.
 *
 * <h2>Why grants should expire</h2>
 * {@link #grant} accepts a null expiry and warns when it gets one. A permanent staff grant is the thing an
 * access review exists to find, and it is the thing that survives somebody changing team. The API allows
 * it because there are legitimate permanent roles; the log line is so that the review has something to
 * start from.
 */
@Service
public class StaffRoleService {

    private static final Logger log = LoggerFactory.getLogger(StaffRoleService.class);

    /** The longest a grant may run before it has to be renewed. */
    private static final Duration MAXIMUM_GRANT = Duration.ofDays(365);

    private final AccountAdministration accounts;
    private final AdminAuditTrail audit;
    private final RolePermissionCatalogue catalogue;
    private final Clock clock;

    public StaffRoleService(AccountAdministration accounts,
                            AdminAuditTrail audit,
                            RolePermissionCatalogue catalogue,
                            Clock clock) {
        this.accounts = accounts;
        this.audit = audit;
        this.catalogue = catalogue;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public List<AccountAdministration.StaffMember> roster() {
        return accounts.staffRoster();
    }

    @Transactional(readOnly = true)
    public List<AccountAdministration.RoleGrant> grantsFor(UUID userId) {
        return accounts.grantsFor(userId);
    }

    /** The role → permission table, so a console can show what a grant would actually confer. */
    @Transactional(readOnly = true)
    public List<RolePermissionCatalogue.RoleDescription> permissionMatrix() {
        return catalogue.describeAll();
    }

    /**
     * Grants a role.
     *
     * @param expiresAt null for a permanent grant, which is permitted and logged
     * @throws NexoraException {@code FORBIDDEN} when the ceiling is exceeded, {@code UNPROCESSABLE} for a
     *         role that cannot be granted this way, {@code USER_NOT_FOUND}
     */
    @Transactional
    public AccountAdministration.RoleGrant grant(NexoraPrincipal actor, UUID targetUserId, Role role,
                                                 Instant expiresAt, String justification) {
        Instant now = clock.instant();

        requireGrantable(role);
        requireWithinCeiling(actor, role, "grant");
        requireNotSelf(actor, targetUserId, role);
        if (ApprovalService.requiresApproval(role)) {
            // The roles that can grant other roles or reach the platform's data wholesale take two people.
            throw new NexoraException(ErrorCode.APPROVAL_REQUIRED,
                    "Granting %s needs a second approver. Request it at /api/v1/admin/approvals.".formatted(role));
        }

        if (expiresAt == null) {
            // Allowed, and noisy. This is the line an access review greps for.
            log.warn("Permanent {} grant to {} by {} — no expiry set ({})",
                    role, targetUserId, actor.userId(), justification);
        } else {
            if (!expiresAt.isAfter(now)) {
                throw NexoraException.validation("expiresAt", "IN_THE_PAST",
                        "An expiry has to be in the future.");
            }
            if (expiresAt.isAfter(now.plus(MAXIMUM_GRANT))) {
                // A ten-year "temporary" grant is a permanent grant that has escaped the review the warning
                // above exists to trigger. Refused rather than clamped, because silently shortening what
                // somebody asked for is how they come to believe the expiry is longer than it is.
                throw NexoraException.validation("expiresAt", "TOO_FAR",
                        "A grant can run for at most %d days.".formatted(MAXIMUM_GRANT.toDays()));
            }
        }

        boolean changed = accounts.grantRole(targetUserId, role, actor.userId(), expiresAt,
                justification, now);

        if (changed) {
            audit.recordRoleChange(actor, targetUserId, role.name(), true, justification);
        }

        log.warn("Role {} granted to {} by {} (expires={})", role, targetUserId, actor.userId(),
                expiresAt);

        return accounts.grantsFor(targetUserId).stream()
                .filter(grant -> grant.role() == role)
                .findFirst()
                .orElseThrow(() -> new NexoraException(ErrorCode.INTERNAL_ERROR,
                        ErrorCode.INTERNAL_ERROR.defaultMessage()));
    }

    /**
     * Revokes a role.
     *
     * <p>The ceiling applies here too, and for a less obvious reason than on granting: without it, an
     * {@code ADMIN} could revoke {@code SUPER_ADMIN} from everyone who holds it and leave the platform with
     * nobody able to undo the change. Removing power you do not have is still exercising it.
     *
     * @return true when a grant existed and was removed
     */
    @Transactional
    public boolean revoke(NexoraPrincipal actor, UUID targetUserId, Role role, String reason) {
        requireGrantable(role);
        requireWithinCeiling(actor, role, "revoke");

        boolean removed = accounts.revokeRole(targetUserId, role, clock.instant());

        if (!removed) {
            // 404: the account does not hold that role. Not an error state worth distinguishing from an
            // unknown account, since both mean "there is nothing here to revoke".
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }

        audit.recordRoleChange(actor, targetUserId, role.name(), false, reason);
        log.warn("Role {} revoked from {} by {} ({})", role, targetUserId, actor.userId(), reason);
        return true;
    }

    // ------------------------------------------------------------------ rules

    /**
     * Roles that cannot be granted through this API at all.
     *
     * <p>{@code USER} because every account already holds it. {@code SERVICE_ACCOUNT} because a service
     * account starts with an empty permission set and is provisioned with an explicit allowlist — granting
     * the role alone would create an identity that looks privileged and can do nothing, and the natural
     * next step would be to widen it by hand.
     *
     * <p>{@code SUPER_ADMIN} because it is break-glass. It requires an activated, time-boxed session with a
     * second approver, none of which this endpoint implements, so granting it here would produce a role
     * that bypasses the controls its own design depends on.
     */
    private static void requireGrantable(Role role) {
        if (role == Role.USER || role == Role.SERVICE_ACCOUNT || role == Role.SUPER_ADMIN) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "That role cannot be granted or revoked through this API.");
        }
    }

    /**
     * The ceiling: strictly below the actor's own highest rank.
     *
     * <p>Strictly, not "at or below". An {@code ADMIN} granting {@code ADMIN} creates a second account with
     * exactly their own power, which is how one compromised staff account becomes two and how a pending
     * revocation becomes reversible by its subject.
     */
    private static void requireWithinCeiling(NexoraPrincipal actor, Role role, String verb) {
        Role ceiling = actor.highestRole();
        if (role.rank() >= ceiling.rank()) {
            log.warn("Refused to {} {} by {}: exceeds the grant ceiling of {}",
                    verb, role, actor.userId(), ceiling);
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "You can only %s roles below your own.".formatted(verb));
        }
    }

    /**
     * Refuses a self-grant.
     *
     * <p>Already implied by the ceiling for an equal role, but not for a lower one — and a lower one still
     * matters: {@code ADMIN} holds no {@code moderation:*} permission at all, by design, so an
     * {@code ADMIN} granting themselves {@code SENIOR_MODERATOR} would acquire enforcement power the
     * separation of duties exists to keep away from them. Two people are required for that, which is what
     * this check enforces.
     */
    private static void requireNotSelf(NexoraPrincipal actor, UUID targetUserId, Role role) {
        if (targetUserId.equals(actor.userId())) {
            log.warn("Refused self-grant of {} by {}", role, actor.userId());
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "You cannot grant a role to yourself.");
        }
    }
}
