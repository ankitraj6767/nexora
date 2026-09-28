package com.nexora.admin.domain;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.api.AdminAuditTrail;
import com.nexora.admin.api.AdminSessionAccess;
import com.nexora.admin.infrastructure.StaffAccountStore;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.outbound.MailSender;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Creating and disabling staff accounts ({@code admin:staff:create}, {@code admin:staff:disable}).
 *
 * <h2>Creating a staff account is an invitation</h2>
 * Nobody sets a password for somebody else, and the inviter never sees a credential or a link. {@link #invite} records
 * an invitation for an email address and a role and mails the address an enrolment link. The invitee signs up (or
 * signs in to an existing account) themselves, enrols the factor their role needs, and calls {@link #accept}. Only
 * then does the role exist on their account:
 * <ul>
 *   <li>the accepting account's primary email must be verified and must be the invited address (compared by hash —
 *       the address is not stored);</li>
 *   <li>the accepting session must already carry the factor the role requires: a passkey for {@code TRUST_SAFETY_ADMIN}
 *       and {@code ADMIN} ({@link Role#requiresWebauthn()}), a TOTP code or a passkey for every other staff role
 *       ({@link Role#requiresMfa()}). This is the "factor before role" order {@code PermitStaffFactorEnrolment}'s
 *       runbook note asks for, enforced rather than recommended — the carve-out that lets a fresh staff account enrol
 *       its first factor is never load-bearing for an invited one;</li>
 *   <li>the inviter must still outrank the role at acceptance, so a demoted inviter's outstanding invitations die with
 *       their rank;</li>
 *   <li>roles {@link ApprovalService#requiresApproval} puts behind two people open a {@code ROLE_GRANT} approval with the
 *       inviter as requester instead of granting.</li>
 * </ul>
 *
 * <h2>Disabling a staff account</h2>
 * {@link #disable} removes every active staff role grant, ends every session, and records what it removed.
 * {@link #enable} restores the removed grants that have not lapsed — directly for the roles a direct grant allows,
 * through approval for the rest — and never restores {@code SUPER_ADMIN}, which is break-glass and granted only through
 * approval with a seven-day bound. The account itself is untouched: it can still sign in as the person it belongs to,
 * with no staff capability. Suspending the person is a different decision, taken on {@code /admin/users/{id}/state}.
 *
 * <p>Every write is audited in the same transaction as the change it records.
 */
@Service
public class StaffAccountService {

    private static final Logger log = LoggerFactory.getLogger(StaffAccountService.class);

    /** How long an invitation link works. */
    static final Duration INVITATION_TTL = Duration.ofDays(7);
    private static final Duration MAXIMUM_GRANT = Duration.ofDays(365);
    private static final int LIST_LIMIT = 100;
    private static final TypeReference<List<Map<String, String>>> GRANTS = new TypeReference<>() {
    };

    private final StaffAccountStore store;
    private final AccountAdministration accounts;
    private final AccountDirectory directory;
    private final AdminSessionAccess sessions;
    private final AdminAuditTrail adminAudit;
    private final AuditRecorder audit;
    private final ApprovalService approvals;
    private final MailSender mail;
    private final NexoraProperties.Branding branding;
    private final ObjectMapper json;
    private final Clock clock;

    public StaffAccountService(StaffAccountStore store, AccountAdministration accounts, AccountDirectory directory,
                               AdminSessionAccess sessions, AdminAuditTrail adminAudit, AuditRecorder audit,
                               ApprovalService approvals, MailSender mail, NexoraProperties properties,
                               ObjectMapper json, Clock clock) {
        this.store = store;
        this.accounts = accounts;
        this.directory = directory;
        this.sessions = sessions;
        this.adminAudit = adminAudit;
        this.audit = audit;
        this.approvals = approvals;
        this.mail = mail;
        this.branding = properties.branding();
        this.json = json;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ invite

    /**
     * Invites an email address to a staff role and mails the enrolment link.
     *
     * <p>The mail is sent inside the transaction: if it cannot be sent the invitation is not recorded, so there is
     * never a pending invitation nobody was told about. The token exists only in the mail.
     */
    @Transactional
    public InvitationView invite(NexoraPrincipal actor, String rawEmail, Role role, Instant grantExpiresAt,
                                 String justification) {
        requirePermission(actor, Permission.ADMIN_STAFF_CREATE);
        Instant now = clock.instant();
        String email = normaliseEmail(rawEmail);
        requireInvitable(role);
        requireWithinCeiling(actor.highestRole(), role, "invite");
        requireExpiry(grantExpiresAt, now);
        byte[] emailHash = Hashing.sha256(email);
        directory.primaryEmailAddress(actor.userId())
                .filter(own -> Hashing.constantTimeEquals(Hashing.sha256(normaliseEmail(own)), emailHash))
                .ifPresent(own -> {
                    throw new NexoraException(ErrorCode.FORBIDDEN, "You can't invite yourself.");
                });

        Optional<StaffAccountStore.Invitation> existing = store.pendingFor(emailHash, role.name());
        if (existing.isPresent()) {
            if (existing.get().expiresAt().isAfter(now)) {
                throw new NexoraException(ErrorCode.CONFLICT,
                        "There is already an open invitation for this address and role. Revoke it to send a new one.");
            }
            store.markRevoked(existing.get().id(), actor.userId(), now); // lapsed: make room for the new one
        }

        UUID id = Uuid7.generate();
        String token = Hashing.randomToken();
        Instant expiresAt = now.plus(INVITATION_TTL);
        String hint = hint(email);
        store.insertInvitation(id, emailHash, hint, role.name(), grantExpiresAt, Hashing.sha256(token),
                actor.userId(), justification, now, expiresAt);

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("role", role.name());
        after.put("emailHint", hint);
        after.put("expiresAt", expiresAt.toString());
        after.put("grantExpiresAt", grantExpiresAt == null ? "" : grantExpiresAt.toString());
        audit.record(AuditRecorder.Entry.write(actor, "admin.staff.invitation.created", "STAFF_INVITATION", id, null,
                justification, Map.of(), after));

        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("productName", branding.productName());
        variables.put("role", roleLabel(role));
        variables.put("acceptUrl", branding.adminBaseUrl() + "/staff/accept?token="
                + URLEncoder.encode(token, StandardCharsets.UTF_8));
        variables.put("expiresAt", expiresAt.toString());
        variables.put("factor", role.requiresWebauthn()
                ? "a passkey"
                : "an authenticator app or a passkey");
        variables.put("supportEmail", branding.supportEmail());
        mail.send(new MailSender.MailMessage(email, "admin.staff-invitation",
                "You've been invited to join the %s staff console".formatted(branding.productName()),
                variables, null));

        log.warn("Staff invitation {} for role {} ({}) by {}", id, role, hint, actor.userId());
        return view(store.find(id).orElseThrow(), now);
    }

    /** Withdraws a pending invitation. The link stops working at once. */
    @Transactional
    public InvitationView revokeInvitation(NexoraPrincipal actor, UUID invitationId, String reason) {
        requirePermission(actor, Permission.ADMIN_STAFF_CREATE);
        Instant now = clock.instant();
        StaffAccountStore.Invitation invitation = store.findForUpdate(invitationId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (!"PENDING".equals(invitation.status())) {
            throw new NexoraException(ErrorCode.CONFLICT, "That invitation is no longer open.");
        }
        requireWithinCeiling(actor.highestRole(), Role.valueOf(invitation.role()), "revoke");
        store.markRevoked(invitationId, actor.userId(), now);
        audit.record(AuditRecorder.Entry.write(actor, "admin.staff.invitation.revoked", "STAFF_INVITATION",
                invitationId, null, reason, Map.of("status", "PENDING"), Map.of("status", "REVOKED")));
        return view(store.find(invitationId).orElseThrow(), now);
    }

    @Transactional(readOnly = true)
    public List<InvitationView> invitations(String status) {
        String normalised = status == null || status.isBlank() ? null : status.strip().toUpperCase(Locale.ROOT);
        if (normalised != null && !List.of("PENDING", "ACCEPTED", "REVOKED").contains(normalised)) {
            throw NexoraException.validation("status", "UNKNOWN", "Status is PENDING, ACCEPTED or REVOKED.");
        }
        Instant now = clock.instant();
        return store.listInvitations(normalised, LIST_LIMIT).stream().map(row -> view(row, now)).toList();
    }

    // ------------------------------------------------------------------ accept

    /**
     * Accepts an invitation on the caller's own account.
     *
     * <p>An unknown, revoked, accepted or lapsed token is one answer — {@code 404} — so the endpoint does not confirm
     * which invitations exist. A token for somebody else's address is also {@code 404}.
     */
    @Transactional
    public AcceptResult accept(NexoraPrincipal invitee, String token) {
        Instant now = clock.instant();
        if (token == null || token.isBlank() || token.length() > 200) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        StaffAccountStore.Invitation invitation = store.findByTokenForUpdate(Hashing.sha256(token.strip()))
                .filter(row -> "PENDING".equals(row.status()) && row.expiresAt().isAfter(now))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        Role role = Role.valueOf(invitation.role());

        if (invitee.accountState() != NexoraPrincipal.AccountState.ACTIVE) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "Only an active account can accept a staff invitation.");
        }
        String primary = directory.primaryEmailAddress(invitee.userId()).orElse(null);
        boolean verified = primary != null && directory.findByVerifiedEmail(primary)
                .map(account -> account.userId().equals(invitee.userId())).orElse(false);
        if (!verified || !Hashing.constantTimeEquals(Hashing.sha256(normaliseEmail(primary)),
                invitation.emailHash())) {
            log.warn("Staff invitation {} presented by {} whose verified email does not match", invitation.id(),
                    invitee.userId());
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        requireFactorFor(invitee, role);

        if (invitee.userId().equals(invitation.invitedBy())) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "You can't accept your own invitation.");
        }
        Role inviterRank = highestActiveRole(invitation.invitedBy(), now);
        if (role.rank() >= inviterRank.rank()) {
            throw new NexoraException(ErrorCode.CONFLICT,
                    "The person who invited you can no longer grant this role. Ask for a new invitation.");
        }
        if (invitation.grantExpiresAt() != null && !invitation.grantExpiresAt().isAfter(now)) {
            throw new NexoraException(ErrorCode.CONFLICT, "The role in this invitation has already expired.");
        }

        String reason = "staff invitation %s: %s".formatted(invitation.id(), invitation.justification());
        UUID approvalId = null;
        boolean granted = false;
        if (ApprovalService.requiresApproval(role)) {
            approvalId = approvals.requestRoleGrantForInvitation(invitation.invitedBy(), invitee, role,
                    invitation.grantExpiresAt(), invitation.id(), reason).id();
        } else {
            granted = accounts.grantRole(invitee.userId(), role, invitation.invitedBy(), invitation.grantExpiresAt(),
                    reason, now);
            if (granted) {
                adminAudit.recordRoleChange(invitee, invitee.userId(), role.name(), true, reason);
            }
        }
        store.markAccepted(invitation.id(), invitee.userId(), approvalId, now);

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("status", "ACCEPTED");
        after.put("role", role.name());
        after.put("invitedBy", invitation.invitedBy().toString());
        after.put("outcome", approvalId != null ? "APPROVAL_PENDING" : "GRANTED");
        if (approvalId != null) {
            after.put("approvalId", approvalId.toString());
        }
        audit.record(AuditRecorder.Entry.write(invitee, "admin.staff.invitation.accepted", "STAFF_INVITATION",
                invitation.id(), invitee.userId(), reason, Map.of("status", "PENDING"), after));
        log.warn("Staff invitation {} accepted by {}: {} {}", invitation.id(), invitee.userId(), role,
                approvalId != null ? "awaiting approval " + approvalId : "granted");
        return new AcceptResult(invitation.id(), role, approvalId == null ? "GRANTED" : "APPROVAL_PENDING",
                approvalId);
    }

    // ------------------------------------------------------------------ disable / enable

    /**
     * Disables a staff account: removes every active staff role grant, ends every session, records both.
     *
     * <p>The actor must outrank the account's highest staff role (a {@code SUPER_ADMIN} may disable another), and may
     * not disable themselves — the way out of a staff role for oneself is a colleague, so an account under suspicion
     * cannot quietly remove its own grants to launder them.
     */
    @Transactional
    public DisableResult disable(NexoraPrincipal actor, UUID userId, String reason) {
        requirePermission(actor, Permission.ADMIN_STAFF_DISABLE);
        Instant now = clock.instant();
        if (actor.userId().equals(userId)) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "You can't disable your own staff account.");
        }
        accounts.adminView(userId).orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        if (store.openDisablementForUpdate(userId).isPresent()) {
            throw new NexoraException(ErrorCode.CONFLICT, "That staff account is already disabled.");
        }
        List<AccountAdministration.RoleGrant> staffGrants = accounts.grantsFor(userId).stream()
                .filter(AccountAdministration.RoleGrant::active)
                .filter(grant -> grant.role().isStaff())
                .toList();
        if (staffGrants.isEmpty()) {
            throw new NexoraException(ErrorCode.CONFLICT, "That account holds no staff role.");
        }
        Role targetHighest = staffGrants.stream().map(AccountAdministration.RoleGrant::role)
                .max(java.util.Comparator.comparingInt(Role::rank)).orElseThrow();
        boolean superOverSuper = actor.highestRole() == Role.SUPER_ADMIN && targetHighest == Role.SUPER_ADMIN;
        if (!superOverSuper) {
            requireWithinCeiling(actor.highestRole(), targetHighest, "disable");
        }

        List<Map<String, String>> removed = new ArrayList<>();
        for (AccountAdministration.RoleGrant grant : staffGrants) {
            if (accounts.revokeRole(userId, grant.role(), now)) {
                adminAudit.recordRoleChange(actor, userId, grant.role().name(), false, "staff disabled: " + reason);
                Map<String, String> entry = new LinkedHashMap<>();
                entry.put("role", grant.role().name());
                entry.put("expiresAt", grant.expiresAt() == null ? "" : grant.expiresAt().toString());
                removed.add(entry);
            }
        }
        int ended = sessions.revokeAllSessions(userId, "STAFF_DISABLED");
        adminAudit.recordSessionRevocation(actor, userId, null, ended, "staff disabled: " + reason);

        UUID id = Uuid7.generate();
        store.insertDisablement(id, userId, actor.userId(), reason, now, toJson(removed), ended);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("disabled", true);
        after.put("rolesRemoved", removed.stream().map(entry -> entry.get("role")).toList());
        after.put("sessionsRevoked", ended);
        audit.record(AuditRecorder.Entry.write(actor, "admin.staff.disabled", "STAFF_ACCOUNT", id, userId, reason,
                Map.of("disabled", false), after));
        log.warn("Staff account {} disabled by {}: removed {}, ended {} session(s)", userId, actor.userId(),
                after.get("rolesRemoved"), ended);
        return new DisableResult(userId, removed.stream().map(entry -> Role.valueOf(entry.get("role"))).toList(),
                ended);
    }

    /**
     * Re-enables a disabled staff account, restoring the grants {@link #disable} removed.
     *
     * <p>Each role goes the way a fresh grant of it would: directly when it is below the actor and needs no approval,
     * through a {@code ROLE_GRANT} approval when it needs two people, and not at all when it has lapsed, is above the
     * actor, or is {@code SUPER_ADMIN}. What happened to each is returned, so a partial restore is visible.
     */
    @Transactional
    public EnableResult enable(NexoraPrincipal actor, UUID userId, String reason) {
        requirePermission(actor, Permission.ADMIN_STAFF_DISABLE);
        Instant now = clock.instant();
        if (actor.userId().equals(userId)) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "You can't re-enable your own staff account.");
        }
        StaffAccountStore.Disablement disablement = store.openDisablementForUpdate(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        List<Role> restored = new ArrayList<>();
        List<UUID> pendingApprovals = new ArrayList<>();
        List<String> skipped = new ArrayList<>();
        for (Map<String, String> grant : fromJson(disablement.revokedGrantsJson())) {
            Role role = Role.valueOf(grant.get("role"));
            String rawExpiry = grant.getOrDefault("expiresAt", "");
            Instant expiresAt = rawExpiry.isBlank() ? null : Instant.parse(rawExpiry);
            String restoreReason = "staff re-enabled: " + reason;
            if (expiresAt != null && !expiresAt.isAfter(now)) {
                skipped.add(role.name() + ": lapsed while disabled");
            } else if (role == Role.SUPER_ADMIN) {
                skipped.add(role.name() + ": break-glass, request it through approval");
            } else if (ApprovalService.requiresApproval(role)) {
                try {
                    pendingApprovals.add(approvals.requestRoleGrant(actor, userId, role, expiresAt, restoreReason)
                            .id());
                } catch (NexoraException e) {
                    skipped.add(role.name() + ": " + e.getMessage());
                }
            } else if (role.rank() >= actor.highestRole().rank()) {
                skipped.add(role.name() + ": above your own role");
            } else {
                if (accounts.grantRole(userId, role, actor.userId(), expiresAt, restoreReason, now)) {
                    adminAudit.recordRoleChange(actor, userId, role.name(), true, restoreReason);
                }
                restored.add(role);
            }
        }
        store.lift(disablement.id(), actor.userId(), reason, now);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("disabled", false);
        after.put("restored", restored.stream().map(Role::name).toList());
        after.put("pendingApprovals", pendingApprovals.stream().map(UUID::toString).toList());
        after.put("skipped", skipped);
        audit.record(AuditRecorder.Entry.write(actor, "admin.staff.enabled", "STAFF_ACCOUNT", disablement.id(),
                userId, reason, Map.of("disabled", true), after));
        log.warn("Staff account {} re-enabled by {}: restored {}, approvals {}, skipped {}", userId, actor.userId(),
                restored, pendingApprovals, skipped);
        return new EnableResult(userId, restored, pendingApprovals, skipped);
    }

    // ------------------------------------------------------------------ rules

    /** Defence in depth behind the route's {@code @RequiresPermission}. */
    private static void requirePermission(NexoraPrincipal actor, String permission) {
        if (!actor.hasPermission(permission)) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
    }

    /** Staff roles below break-glass. Product roles are self-service and SUPER_ADMIN is approval-only. */
    static void requireInvitable(Role role) {
        if (role == null || !role.isStaff() || role.isBreakGlass()) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "Only staff roles below SUPER_ADMIN can be granted by invitation.");
        }
    }

    static void requireWithinCeiling(Role actorHighest, Role role, String verb) {
        if (role.rank() >= actorHighest.rank()) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "You can only %s roles below your own.".formatted(verb));
        }
    }

    /** The factor the role needs, on the accepting session itself. */
    static void requireFactorFor(NexoraPrincipal invitee, Role role) {
        if (role.requiresWebauthn() && !invitee.webauthnSatisfied()) {
            throw new NexoraException(ErrorCode.MFA_REQUIRED,
                    "This role needs a passkey. Add one to your account, sign in with it, then accept again.");
        }
        if (role.requiresMfa() && !invitee.mfaSatisfied()) {
            throw new NexoraException(ErrorCode.MFA_REQUIRED,
                    "This role needs two-factor sign-in. Set up an authenticator app or a passkey, sign in with "
                            + "it, then accept again.");
        }
    }

    private static void requireExpiry(Instant grantExpiresAt, Instant now) {
        if (grantExpiresAt == null) {
            return;
        }
        if (!grantExpiresAt.isAfter(now)) {
            throw NexoraException.validation("expiresAt", "IN_THE_PAST", "An expiry has to be in the future.");
        }
        if (grantExpiresAt.isAfter(now.plus(MAXIMUM_GRANT))) {
            throw NexoraException.validation("expiresAt", "TOO_FAR", "A grant can run for at most 365 days.");
        }
    }

    private Role highestActiveRole(UUID userId, Instant now) {
        return accounts.grantsFor(userId).stream()
                .filter(AccountAdministration.RoleGrant::active)
                .filter(grant -> grant.expiresAt() == null || grant.expiresAt().isAfter(now))
                .map(AccountAdministration.RoleGrant::role)
                .max(java.util.Comparator.comparingInt(Role::rank))
                .orElse(Role.USER);
    }

    static String normaliseEmail(String raw) {
        if (raw == null) {
            throw NexoraException.validation("email", "REQUIRED", "An email address is required.");
        }
        String email = raw.strip().toLowerCase(Locale.ROOT);
        int at = email.indexOf('@');
        if (email.length() > 254 || at <= 0 || at != email.lastIndexOf('@') || at == email.length() - 1
                || email.indexOf('.', at) < 0 || email.chars().anyMatch(ch -> ch <= ' ')) {
            throw NexoraException.validation("email", "INVALID", "That doesn't look like an email address.");
        }
        return email;
    }

    /** {@code a•••@example.com}: enough for the inviter to recognise, not enough to recover the address. */
    static String hint(String email) {
        int at = email.indexOf('@');
        String domain = email.substring(at + 1);
        String hint = email.charAt(0) + "•••@" + domain;
        return hint.length() > 80 ? hint.substring(0, 80) : hint;
    }

    private static String roleLabel(Role role) {
        return role.name().charAt(0) + role.name().substring(1).toLowerCase(Locale.ROOT).replace('_', ' ');
    }

    private InvitationView view(StaffAccountStore.Invitation row, Instant now) {
        String status = "PENDING".equals(row.status()) && !row.expiresAt().isAfter(now) ? "EXPIRED" : row.status();
        return new InvitationView(row.id(), row.emailHint(), Role.valueOf(row.role()), row.grantExpiresAt(),
                row.invitedBy(), row.justification(), status, row.createdAt(), row.expiresAt(), row.acceptedAt(),
                row.acceptedUserId(), row.approvalId(), row.revokedAt());
    }

    private String toJson(List<Map<String, String>> grants) {
        try {
            return json.writeValueAsString(grants);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Could not record the removed grants", e);
        }
    }

    private List<Map<String, String>> fromJson(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        try {
            return json.readValue(raw, GRANTS);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Could not read the removed grants", e);
        }
    }

    // ------------------------------------------------------------------ views

    /** An invitation as the console shows it. Never the address and never the token. */
    public record InvitationView(UUID id, String emailHint, Role role, Instant grantExpiresAt, UUID invitedBy,
                                 String justification, String status, Instant createdAt, Instant expiresAt,
                                 Instant acceptedAt, UUID acceptedUserId, UUID approvalId, Instant revokedAt) {
    }

    /** @param outcome {@code GRANTED} or {@code APPROVAL_PENDING} */
    public record AcceptResult(UUID invitationId, Role role, String outcome, UUID approvalId) {
    }

    public record DisableResult(UUID userId, List<Role> rolesRemoved, int sessionsRevoked) {
    }

    public record EnableResult(UUID userId, List<Role> restored, List<UUID> pendingApprovals, List<String> skipped) {
    }
}
