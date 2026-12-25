package com.nexora.admin.domain;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.api.AdminAuditTrail;
import com.nexora.admin.infrastructure.ApprovalStore;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Two-person approval for the actions one staff member must not be able to take alone.
 *
 * <h2>What needs one</h2>
 * <ul>
 *   <li>{@code ROLE_GRANT} of {@code TRUST_SAFETY_ADMIN}, {@code ADMIN} or {@code SUPER_ADMIN}. The direct grant route
 *       answers {@code 409 APPROVAL_REQUIRED} for these; {@code SUPER_ADMIN} is reachable <em>only</em> here, needs
 *       both people to hold {@code SUPER_ADMIN}, and must be time-boxed (≤ 7 days).</li>
 *   <li>{@code ACCOUNT_BAN} from the admin console ({@code POST /admin/users/{id}/state} with {@code BANNED}). A ban
 *       decided through moderation already has its own second approver ({@code /moderation/decisions/{id}/confirm})
 *       and does not come through here.</li>
 * </ul>
 *
 * <h2>The rules</h2>
 * See {@link #approverRefusal}: the approver is a different person from the requester and from the target, holds
 * the permission the action itself needs (and, for a role grant, is above the role — the same ceiling as a direct
 * grant), and the request is still pending and less than 24 hours old. The action is executed at approval, in the
 * same transaction, by the approver. {@code security_approval_distinct_actor} refuses requester = approver in the
 * database as well.
 */
@Service
public class ApprovalService {

    private static final Logger log = LoggerFactory.getLogger(ApprovalService.class);

    public static final Duration REQUEST_TTL = Duration.ofHours(24);
    private static final Duration SUPER_ADMIN_MAX_GRANT = Duration.ofDays(7);
    private static final Duration MAX_GRANT = Duration.ofDays(365);
    private static final Set<Role> APPROVAL_ROLES = Set.of(Role.TRUST_SAFETY_ADMIN, Role.ADMIN, Role.SUPER_ADMIN);
    private static final String ENDPOINT = "admin.approvals.list";
    private static final TypeReference<Map<String, String>> PAYLOAD = new TypeReference<>() {
    };

    public enum Action { ROLE_GRANT, ACCOUNT_BAN }

    private final ApprovalStore store;
    private final AccountAdministration accounts;
    private final AdminUserService adminUsers;
    private final AdminAuditTrail adminAudit;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final ObjectMapper json;
    private final Clock clock;

    public ApprovalService(ApprovalStore store, AccountAdministration accounts, AdminUserService adminUsers,
                           AdminAuditTrail adminAudit, AuditRecorder audit, SignedCursor cursors, ObjectMapper json,
                           Clock clock) {
        this.store = store;
        this.accounts = accounts;
        this.adminUsers = adminUsers;
        this.adminAudit = adminAudit;
        this.audit = audit;
        this.cursors = cursors;
        this.json = json;
        this.clock = clock;
    }

    /** Whether a direct grant of {@code role} must go through an approval instead. */
    public static boolean requiresApproval(Role role) {
        return APPROVAL_ROLES.contains(role);
    }

    // ------------------------------------------------------------------ request

    @Transactional
    public View requestRoleGrant(NexoraPrincipal requester, UUID targetUserId, Role role, Instant grantExpiresAt,
                                 String justification) {
        Instant now = clock.instant();
        if (!requester.hasPermission(Permission.ADMIN_ROLE_GRANT)) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        if (role == null || !APPROVAL_ROLES.contains(role)) {
            throw NexoraException.validation("role", "NO_APPROVAL_NEEDED",
                    "Only TRUST_SAFETY_ADMIN, ADMIN and SUPER_ADMIN grants go through approval. Grant others directly.");
        }
        requireNotSelf(requester, targetUserId);
        requireWithinCeiling(requester, role);
        if (role == Role.SUPER_ADMIN) {
            if (grantExpiresAt == null) {
                throw NexoraException.validation("expiresAt", "REQUIRED", "A SUPER_ADMIN grant must expire.");
            }
            if (grantExpiresAt.isAfter(now.plus(SUPER_ADMIN_MAX_GRANT))) {
                throw NexoraException.validation("expiresAt", "TOO_FAR", "A SUPER_ADMIN grant can run for at most 7 days.");
            }
        }
        if (grantExpiresAt != null) {
            if (!grantExpiresAt.isAfter(now)) {
                throw NexoraException.validation("expiresAt", "IN_THE_PAST", "An expiry has to be in the future.");
            }
            if (grantExpiresAt.isAfter(now.plus(MAX_GRANT))) {
                throw NexoraException.validation("expiresAt", "TOO_FAR", "A grant can run for at most 365 days.");
            }
        }
        accounts.adminView(targetUserId).orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        Map<String, String> payload = new LinkedHashMap<>();
        payload.put("role", role.name());
        payload.put("grantExpiresAt", grantExpiresAt == null ? "" : grantExpiresAt.toString());
        return create(requester, Action.ROLE_GRANT, "ROLE_GRANT:" + role.name(), targetUserId, payload,
                justification, now);
    }

    @Transactional
    public View requestBan(NexoraPrincipal requester, UUID targetUserId, String reason) {
        Instant now = clock.instant();
        if (!requester.hasPermission(Permission.ADMIN_USER_STATE_WRITE)) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        requireNotSelf(requester, targetUserId);
        AccountAdministration.AdminAccount target = accounts.adminView(targetUserId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        if (target.state() == NexoraPrincipal.AccountState.BANNED) {
            throw new NexoraException(ErrorCode.CONFLICT, "That account is already banned.");
        }
        return create(requester, Action.ACCOUNT_BAN, "ACCOUNT_BAN", targetUserId, Map.of("state", "BANNED"),
                reason, now);
    }

    /**
     * A {@code ROLE_GRANT} approval opened when a staff invitation for a two-person role is accepted.
     *
     * <p>The <b>inviter</b> is the requester — the grant was their decision, checked against their ceiling when they
     * invited — and the invitee is the target, so the ordinary {@link #approve} rules apply unchanged: the approver
     * must be neither of them, must hold {@code admin:role:grant} and must be above the role. The audit row is written
     * by the invitee's request, which is what opened it, and names the inviter.
     */
    @Transactional
    public View requestRoleGrantForInvitation(UUID inviterId, NexoraPrincipal invitee, Role role,
                                              Instant grantExpiresAt, UUID invitationId, String justification) {
        Instant now = clock.instant();
        if (role == null || !APPROVAL_ROLES.contains(role) || role == Role.SUPER_ADMIN) {
            throw NexoraException.validation("role", "NO_APPROVAL_NEEDED",
                    "Only TRUST_SAFETY_ADMIN and ADMIN invitations go through approval.");
        }
        if (inviterId.equals(invitee.userId())) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "You can't accept your own invitation.");
        }
        String scope = "ROLE_GRANT:" + role.name();
        store.lockPendingTarget(invitee.userId(), scope);
        if (store.pendingExists(invitee.userId(), scope, now)) {
            throw new NexoraException(ErrorCode.CONFLICT, "There is already a pending request for this.");
        }
        Map<String, String> payload = new LinkedHashMap<>();
        payload.put("role", role.name());
        payload.put("grantExpiresAt", grantExpiresAt == null ? "" : grantExpiresAt.toString());
        payload.put("invitationId", invitationId.toString());
        UUID id = Uuid7.generate();
        store.insert(id, invitee.userId(), scope, Action.ROLE_GRANT.name(), invitee.userId(), toJson(payload),
                inviterId, justification, now, now.plus(REQUEST_TTL));
        Map<String, Object> after = new LinkedHashMap<>(payload);
        after.put("status", "PENDING");
        after.put("requestedBy", inviterId.toString());
        audit.record(AuditRecorder.Entry.write(invitee, "admin.approval.requested", "APPROVAL", id,
                invitee.userId(), justification, Map.of(), after));
        log.warn("Approval {} opened by staff invitation {}: {} for {} (requested by {})", id, invitationId, scope,
                invitee.userId(), inviterId);
        return view(store.find(id).orElseThrow(), now);
    }

    private View create(NexoraPrincipal requester, Action action, String scope, UUID targetUserId,
                        Map<String, String> payload, String justification, Instant now) {
        store.lockPendingTarget(targetUserId, scope);
        if (store.pendingExists(targetUserId, scope, now)) {
            throw new NexoraException(ErrorCode.CONFLICT, "There is already a pending request for this.");
        }
        UUID id = Uuid7.generate();
        store.insert(id, targetUserId, scope, action.name(), targetUserId, toJson(payload), requester.userId(),
                justification, now, now.plus(REQUEST_TTL));
        Map<String, Object> after = new LinkedHashMap<>(payload);
        after.put("status", "PENDING");
        audit.record(AuditRecorder.Entry.write(requester, "admin.approval.requested", "APPROVAL", id, targetUserId,
                justification, Map.of(), after));
        log.warn("Approval {} requested by {}: {} on {}", id, requester.userId(), scope, targetUserId);
        return view(store.find(id).orElseThrow(), now);
    }

    // ------------------------------------------------------------------ decide

    @Transactional
    public View approve(NexoraPrincipal approver, UUID id, String note) {
        Instant now = clock.instant();
        ApprovalStore.Row row = store.findForUpdate(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        Map<String, String> payload = fromJson(row.payloadJson());
        Action action = Action.valueOf(row.action());
        Role role = action == Action.ROLE_GRANT ? Role.valueOf(payload.get("role")) : null;
        String requiredPermission = action == Action.ROLE_GRANT
                ? Permission.ADMIN_ROLE_GRANT : Permission.ADMIN_USER_STATE_WRITE;
        Refusal refusal = approverRefusal(row.requesterId(), approver.userId(), row.targetUserId(), row.status(),
                row.expiresAt(), now, approver.hasPermission(requiredPermission), approver.highestRole(), role);
        if (refusal != null) {
            throw refusal.toException();
        }
        store.decide(id, "APPROVED", approver.userId(), note, now);
        audit.record(AuditRecorder.Entry.write(approver, "admin.approval.approved", "APPROVAL", id,
                row.targetUserId(), note, Map.of("status", "PENDING"),
                Map.of("status", "APPROVED", "requestedBy", row.requesterId().toString())));

        String reason = "approval %s: %s".formatted(id, row.justification());
        if (action == Action.ROLE_GRANT) {
            String rawExpiry = payload.getOrDefault("grantExpiresAt", "");
            Instant grantExpiresAt = rawExpiry.isBlank() ? null : Instant.parse(rawExpiry);
            if (grantExpiresAt != null && !grantExpiresAt.isAfter(now)) {
                throw new NexoraException(ErrorCode.CONFLICT, "The requested grant expiry has already passed.");
            }
            // Granted by the requester, whose decision it was; approved (and audited) by the approver.
            boolean changed = accounts.grantRole(row.targetUserId(), role, row.requesterId(), grantExpiresAt,
                    reason, now);
            if (changed) {
                adminAudit.recordRoleChange(approver, row.targetUserId(), role.name(), true, reason);
            }
        } else {
            adminUsers.applyApprovedBan(approver, row.targetUserId(), reason);
        }
        store.markExecuted(id, now);
        log.warn("Approval {} approved by {} and executed ({} on {})", id, approver.userId(), row.scope(),
                row.targetUserId());
        return view(store.find(id).orElseThrow(), now);
    }

    @Transactional
    public View reject(NexoraPrincipal approver, UUID id, String note) {
        Instant now = clock.instant();
        ApprovalStore.Row row = store.findForUpdate(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (approver.userId().equals(row.requesterId())) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "Withdraw your own request with cancel.");
        }
        requirePending(row, now);
        store.decide(id, "REJECTED", approver.userId(), note, now);
        audit.record(AuditRecorder.Entry.write(approver, "admin.approval.rejected", "APPROVAL", id,
                row.targetUserId(), note, Map.of("status", "PENDING"), Map.of("status", "REJECTED")));
        return view(store.find(id).orElseThrow(), now);
    }

    @Transactional
    public View cancel(NexoraPrincipal requester, UUID id, String note) {
        Instant now = clock.instant();
        ApprovalStore.Row row = store.findForUpdate(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (!requester.userId().equals(row.requesterId())) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "Only the person who asked can cancel a request.");
        }
        requirePending(row, now);
        // Cancelled has no approver: the CHECK allows a CANCELLED row with approver_id NULL.
        store.decide(id, "CANCELLED", null, note, now);
        audit.record(AuditRecorder.Entry.write(requester, "admin.approval.cancelled", "APPROVAL", id,
                row.targetUserId(), note, Map.of("status", "PENDING"), Map.of("status", "CANCELLED")));
        return view(store.find(id).orElseThrow(), now);
    }

    // ------------------------------------------------------------------ read

    @Transactional
    public Page<View> list(NexoraPrincipal viewer, String status, UUID targetUserId, String cursor, int limit) {
        Instant now = clock.instant();
        store.expireLapsed(now);
        String normalised = status == null || status.isBlank() ? null : status.strip().toUpperCase(Locale.ROOT);
        if (normalised != null && !Set.of("PENDING", "APPROVED", "REJECTED", "CANCELLED", "EXPIRED")
                .contains(normalised)) {
            throw NexoraException.validation("status", "UNKNOWN",
                    "Status is PENDING, APPROVED, REJECTED, CANCELLED or EXPIRED.");
        }
        int capped = Math.clamp(limit, 1, 100);
        String filter = SignedCursor.filterHash(normalised, targetUserId);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filter);
        var rows = store.list(normalised, targetUserId, decoded.map(Cursor::sortKeyAsInstant).orElse(null),
                decoded.map(Cursor::lastId).orElse(null), capped + 1);
        String next = null;
        if (rows.size() > capped) {
            rows = rows.subList(0, capped);
            ApprovalStore.Row last = rows.getLast();
            next = cursors.encode(Cursor.ofInstant(last.createdAt(), last.id(), viewer.userId(), ENDPOINT, filter,
                    now));
        }
        return Page.of(rows.stream().map(row -> view(row, now)).toList(), next);
    }

    @Transactional(readOnly = true)
    public View read(UUID id) {
        return store.find(id).map(row -> view(row, clock.instant()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }

    // ------------------------------------------------------------------ rules

    /**
     * Why this approver may not approve this request, or null when they may.
     *
     * @param approverHoldsActionPermission whether the approver holds the permission the action itself needs
     * @param role                          the role being granted, or null for a ban
     */
    static Refusal approverRefusal(UUID requesterId, UUID approverId, UUID targetUserId, String status,
                                   Instant expiresAt, Instant now, boolean approverHoldsActionPermission,
                                   Role approverHighest, Role role) {
        if (approverId.equals(requesterId)) {
            return Refusal.SAME_PERSON;
        }
        if (approverId.equals(targetUserId)) {
            return Refusal.APPROVER_IS_TARGET;
        }
        if (!"PENDING".equals(status)) {
            return Refusal.NOT_PENDING;
        }
        if (!expiresAt.isAfter(now)) {
            return Refusal.EXPIRED;
        }
        if (!approverHoldsActionPermission) {
            return Refusal.LACKS_ACTION_PERMISSION;
        }
        if (role != null) {
            boolean withinCeiling = role == Role.SUPER_ADMIN
                    ? approverHighest == Role.SUPER_ADMIN
                    : role.rank() < approverHighest.rank();
            if (!withinCeiling) {
                return Refusal.ABOVE_CEILING;
            }
        }
        return null;
    }

    enum Refusal {
        SAME_PERSON(ErrorCode.FORBIDDEN, "The second approver has to be somebody else."),
        APPROVER_IS_TARGET(ErrorCode.FORBIDDEN, "You can't approve an action on your own account."),
        NOT_PENDING(ErrorCode.CONFLICT, "This request has already been decided."),
        EXPIRED(ErrorCode.CONFLICT, "This request expired. Ask for a new one."),
        LACKS_ACTION_PERMISSION(ErrorCode.FORBIDDEN, "You can't approve an action you couldn't take yourself."),
        ABOVE_CEILING(ErrorCode.FORBIDDEN, "You can only approve roles below your own.");

        private final ErrorCode code;
        private final String message;

        Refusal(ErrorCode code, String message) {
            this.code = code;
            this.message = message;
        }

        NexoraException toException() {
            return new NexoraException(code, message);
        }
    }

    private static void requireNotSelf(NexoraPrincipal actor, UUID targetUserId) {
        if (actor.userId().equals(targetUserId)) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "You can't request this for your own account.");
        }
    }

    private static void requireWithinCeiling(NexoraPrincipal actor, Role role) {
        boolean ok = role == Role.SUPER_ADMIN
                ? actor.highestRole() == Role.SUPER_ADMIN
                : role.rank() < actor.highestRole().rank();
        if (!ok) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "You can only request roles below your own.");
        }
    }

    private static void requirePending(ApprovalStore.Row row, Instant now) {
        if (!"PENDING".equals(row.status())) {
            throw new NexoraException(ErrorCode.CONFLICT, "This request has already been decided.");
        }
        if (!row.expiresAt().isAfter(now)) {
            throw new NexoraException(ErrorCode.CONFLICT, "This request expired.");
        }
    }

    private View view(ApprovalStore.Row row, Instant now) {
        String status = "PENDING".equals(row.status()) && !row.expiresAt().isAfter(now) ? "EXPIRED" : row.status();
        Map<String, String> payload = fromJson(row.payloadJson());
        String rawExpiry = payload.getOrDefault("grantExpiresAt", "");
        return new View(row.id(), row.action(), row.scope(), row.targetUserId(), payload.get("role"),
                rawExpiry.isBlank() ? null : Instant.parse(rawExpiry), row.requesterId(), row.justification(),
                status, row.createdAt(), row.expiresAt(), row.approverId(), row.decidedAt(), row.decisionNote(),
                row.executedAt());
    }

    private String toJson(Map<String, String> payload) {
        try {
            return json.writeValueAsString(payload);
        } catch (JsonProcessingException e) {
            return "{}";
        }
    }

    private Map<String, String> fromJson(String raw) {
        if (raw == null || raw.isBlank()) {
            return Map.of();
        }
        try {
            return json.readValue(raw, PAYLOAD);
        } catch (JsonProcessingException e) {
            return Map.of();
        }
    }

    /**
     * @param role           for ROLE_GRANT, the role requested
     * @param grantExpiresAt for ROLE_GRANT, when the granted role will lapse (null: permanent)
     * @param status         PENDING, APPROVED, REJECTED, CANCELLED or EXPIRED
     * @param deciderId      the approver (or rejecter); null when pending or cancelled
     */
    public record View(UUID id, String action, String scope, UUID targetUserId, String role, Instant grantExpiresAt,
                       UUID requesterId, String justification, String status, Instant createdAt, Instant expiresAt,
                       UUID deciderId, Instant decidedAt, String decisionNote, Instant executedAt) {
    }
}
