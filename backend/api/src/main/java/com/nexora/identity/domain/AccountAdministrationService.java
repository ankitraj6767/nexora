package com.nexora.identity.domain;

import com.nexora.identity.api.AccountAdministration;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.identity.infrastructure.UserRoleRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.platform.security.Role;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The {@code identity} module's implementation of {@link AccountAdministration}.
 *
 * <p>Performs administrative reads and role writes. It does <b>not</b> decide whether the caller may:
 * the permission, the grant ceiling and the audit row all live in {@code admin}. This class is the only
 * writer of {@code identity_user_role} outside registration, and it keeps the principal cache honest
 * after every write.
 */
@Service
public class AccountAdministrationService implements AccountAdministration {

    private static final Logger log = LoggerFactory.getLogger(AccountAdministrationService.class);

    /**
     * The shortest search term accepted.
     *
     * <p>Two characters, because a single character matches a large fraction of the table and turns the
     * search into a slow enumeration. It is a floor on cost rather than on usefulness — the permission
     * is what stops enumeration being <em>permitted</em>; this stops it being cheap.
     */
    private static final int MINIMUM_TERM_LENGTH = 2;

    private final UserRepository users;
    private final UserRoleRepository roles;
    private final PrincipalLoader principalLoader;
    private final int pageSizeMax;
    /** Role grants and revocations (IdentityEvents), in the same transaction as the role row. */
    private final com.nexora.platform.event.DomainEventPublisher events;

    public AccountAdministrationService(UserRepository users,
                                        UserRoleRepository roles,
                                        PrincipalLoader principalLoader,
                                        NexoraProperties properties,
                                        com.nexora.platform.event.DomainEventPublisher events) {
        this.events = events;
        this.users = users;
        this.roles = roles;
        this.principalLoader = principalLoader;
        this.pageSizeMax = properties.limits().pageSizeMax();
    }

    // ------------------------------------------------------------------ reads

    @Override
    @Transactional(readOnly = true)
    public List<AdminAccount> search(String term, NexoraPrincipal.AccountState state, UUID beforeId,
                                     int limit) {
        String normalised = term == null ? "" : term.strip();
        if (normalised.length() < MINIMUM_TERM_LENGTH) {
            throw NexoraException.validation("q", "TOO_SHORT",
                    "Search for at least %d characters.".formatted(MINIMUM_TERM_LENGTH));
        }

        // The LIKE pattern is built from user input, so the wildcards have to go. Without this a term
        // of "%" matches every account in one request — which is not injection (the parameter is bound)
        // but is exactly the enumeration the minimum length above exists to make expensive.
        String escaped = normalised
                .replace("\\", "\\\\")
                .replace("%", "\\%")
                .replace("_", "\\_");

        int capped = Math.min(Math.max(limit, 1), pageSizeMax);

        return users.adminSearch(escaped, state, beforeId, Limit.of(capped)).stream()
                .map(AccountAdministrationService::toAdminAccount)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<AdminAccount> adminView(UUID userId) {
        return users.findById(userId).map(AccountAdministrationService::toAdminAccount);
    }

    @Override
    @Transactional(readOnly = true)
    public List<RoleGrant> grantsFor(UUID userId) {
        Instant now = Instant.now();
        return roles.findByUserId(userId).stream()
                .map(grant -> toRoleGrant(grant, now))
                // Newest first, and privileged grants ahead of the ubiquitous USER row, so the
                // interesting line is at the top of the list rather than wherever it sorted.
                .sorted(Comparator
                        .comparingInt((RoleGrant grant) -> grant.role() == Role.USER ? 1 : 0)
                        .thenComparing(RoleGrant::grantedAt, Comparator.reverseOrder()))
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<StaffMember> staffRoster() {
        Instant now = Instant.now();
        List<UserEntity> accounts = users.findStaffAccounts();
        if (accounts.isEmpty()) {
            return List.of();
        }

        // One query for every grant, then grouped in memory. The alternative — a grants lookup per
        // account — is an N+1 on a page whose whole purpose is the periodic access review, i.e. the
        // one screen somebody loads while looking at every staff member at once.
        Map<UUID, List<RoleGrant>> byUser = new LinkedHashMap<>();
        for (UserRoleEntity grant : roles.findAllPrivilegedGrants()) {
            byUser.computeIfAbsent(grant.getUserId(), key -> new ArrayList<>())
                    .add(toRoleGrant(grant, now));
        }

        return accounts.stream()
                .map(account -> new StaffMember(
                        account.getId(),
                        account.getHandle(),
                        account.getDisplayName(),
                        account.getState(),
                        byUser.getOrDefault(account.getId(), List.of()).stream()
                                .sorted(Comparator.comparingInt(
                                        (RoleGrant grant) -> -grant.role().rank()))
                                .toList()))
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public AccountTotals totals(Instant now) {
        Map<NexoraPrincipal.AccountState, Long> byState =
                new EnumMap<>(NexoraPrincipal.AccountState.class);
        // Every state present, including the zeroes. A dashboard that has to distinguish "no banned
        // accounts" from "the banned count did not load" will get that wrong, and the direction it
        // gets it wrong in is reassuring.
        for (NexoraPrincipal.AccountState state : NexoraPrincipal.AccountState.values()) {
            byState.put(state, 0L);
        }

        long total = 0;
        for (Object[] row : users.countByState()) {
            NexoraPrincipal.AccountState state = (NexoraPrincipal.AccountState) row[0];
            long count = ((Number) row[1]).longValue();
            byState.put(state, count);
            total += count;
        }

        return new AccountTotals(
                total,
                Map.copyOf(byState),
                users.countRegisteredSince(now.minus(Duration.ofDays(1))),
                users.countRegisteredSince(now.minus(Duration.ofDays(7))),
                users.countActiveSince(now.minus(Duration.ofDays(1))),
                users.countActiveSince(now.minus(Duration.ofDays(7))),
                users.countActiveSince(now.minus(Duration.ofDays(30))),
                users.findStaffAccounts().size());
    }

    // ------------------------------------------------------------------ role writes

    @Override
    @Transactional
    public boolean grantRole(UUID userId, Role role, UUID grantedBy, Instant expiresAt,
                             String justification, Instant now) {
        UserEntity user = users.findById(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));

        if (role == Role.USER) {
            // Every account already holds it from registration, and granting it again would create a
            // second USER row that findActiveByUserId would return twice. Refused rather than ignored,
            // because a caller asking for this has misunderstood something.
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "Every account already holds the USER role.");
        }

        if (expiresAt != null && !expiresAt.isAfter(now)) {
            // A grant that has already lapsed is invisible to findActiveByUserId, so it would report
            // success and change nothing.
            throw NexoraException.validation("expiresAt", "IN_THE_PAST",
                    "An expiry has to be in the future.");
        }

        // Replace rather than add. A second live grant for the same role is not more access, it is two
        // rows to revoke — and the revoke path deletes by (user, role), so it would remove both and the
        // audit trail would show one revocation for two grants.
        boolean existed = roles.existsByUserIdAndRole(userId, role);
        if (existed) {
            roles.deleteByUserIdAndRole(userId, role);
        }

        roles.save(new UserRoleEntity(
                Uuid7.generate(), userId, role, grantedBy, now, expiresAt, justification));

        // Without this the account keeps its old permission set for up to the principal cache TTL. For
        // a grant that is a slow success; for the revoke path below it is thirty seconds of access
        // somebody has decided to remove, which is the direction that matters.
        principalLoader.invalidate(userId);

        // The user row's staff flag is set, never cleared — see UserEntity.markStaff. That asymmetry is
        // deliberate on its side and worth knowing here: revoking every staff role leaves is_staff
        // true, so it means "has been staff", not "is staff". The authorization path reads roles, not
        // this flag, so the flag is a records question rather than an access one.
        if (role.isStaff() && !user.isStaff()) {
            user.markStaff();
            users.save(user);
        }

        events.publish(new com.nexora.identity.api.IdentityEvents.UserRoleGranted(
                com.nexora.platform.id.Uuid7.generate(), userId, role, grantedBy, expiresAt, now));
        log.info("Granted {} to {} by {} (expires={})", role, userId, grantedBy, expiresAt);
        return true;
    }

    @Override
    @Transactional
    public boolean revokeRole(UUID userId, Role role, Instant now) {
        if (role == Role.USER) {
            // Removing it would leave the account with no role at all, at which point PrincipalLoader
            // defaults it back to USER with a warning — so the call would appear to work, change
            // nothing observable, and log an oddity every request.
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "The USER role cannot be revoked.");
        }

        if (!roles.existsByUserIdAndRole(userId, role)) {
            return false;
        }

        roles.deleteByUserIdAndRole(userId, role);
        principalLoader.invalidate(userId);

        events.publish(new com.nexora.identity.api.IdentityEvents.UserRoleRevoked(
                com.nexora.platform.id.Uuid7.generate(), userId, role, now));
        log.info("Revoked {} from {}", role, userId);
        return true;
    }

    // ------------------------------------------------------------------ mapping

    private static AdminAccount toAdminAccount(UserEntity user) {
        return new AdminAccount(
                user.getId(),
                user.getHandle(),
                user.getDisplayName(),
                user.getState(),
                user.getAgeBand(),
                user.getAccountType(),
                user.getRegion(),
                user.getLocale(),
                user.isStaff(),
                user.isRestrictedProcessing(),
                user.getLastActiveAt(),
                user.getCreatedAt());
    }

    private static RoleGrant toRoleGrant(UserRoleEntity grant, Instant now) {
        return new RoleGrant(
                grant.getId(),
                grant.getRole(),
                grant.getGrantedBy(),
                grant.getGrantedAt(),
                grant.getExpiresAt(),
                grant.getJustification(),
                grant.isActive(now));
    }
}
