package com.nexora.identity.api;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * The {@code identity} module's surface for administrative reads and role changes.
 *
 * <h2>Why this is separate from {@link AccountDirectory}</h2>
 * {@code AccountDirectory} is what every module uses to answer "who is this account". This is what
 * <em>one</em> module uses to answer "show me any account, and change who may do what". Keeping them
 * apart matters for a reason beyond tidiness: the methods below can enumerate the account table and
 * escalate privilege, and a reviewer asking "what can reach that capability" should get a short answer
 * from one small file rather than having to scan the interface every module depends on.
 *
 * <h2>Why the writes live in {@code identity} rather than in {@code admin}</h2>
 * {@code identity} owns {@code identity_user} and {@code identity_user_role}
 * ({@code MODULE_BOUNDARIES.md} rule 1). {@code admin} decides <em>whether</em> a change is permitted —
 * the permission, the grant ceiling, the audit — and this module performs it. The alternative, letting
 * {@code admin} hold the repositories, would put two modules in a position to write the role table and
 * make the grant ceiling something each of them had to remember.
 *
 * <h2>What is deliberately not here</h2>
 * No email or phone. Contact details are gated behind {@code admin:user:contact:read:case} and a
 * justification, and they are read through {@link AccountDirectory#primaryEmailAddress} at that one
 * audited call site rather than being folded into every administrative read.
 */
public interface AccountAdministration {

    /**
     * Administrative account search.
     *
     * <p>Unlike every user-facing search, this returns accounts in <b>any</b> state — the accounts an
     * administrator most needs to find are the suspended and banned ones. It is therefore gated on
     * {@code admin:user:search}, which no product role holds.
     *
     * @param term    handle or display-name fragment, at least two characters
     * @param state   restrict to one account state, or null for all
     * @param beforeId keyset cursor: the last id from the previous page, or null for the first
     * @param limit   page size, clamped by the caller
     */
    List<AdminAccount> search(String term, NexoraPrincipal.AccountState state, UUID beforeId,
                              int limit);

    /** One account, with the administrative fields {@link AccountDirectory.Account} omits. */
    Optional<AdminAccount> adminView(UUID userId);

    /** Every role grant on an account, including lapsed ones, newest first. */
    List<RoleGrant> grantsFor(UUID userId);

    /** Accounts holding any role other than {@code USER}, with their grants. */
    List<StaffMember> staffRoster();

    /**
     * Grants a role.
     *
     * <p>Idempotent on the {@code (user, role)} pair: re-granting a role the account already holds
     * replaces the grant, so extending an expiring one is the same call as making it. Returns whether
     * anything changed, so the caller can decide not to write an audit row for a no-op.
     *
     * <p>Invalidates the principal cache, so the grant is effective on the next request rather than
     * within the cache TTL. A role change that takes thirty seconds to apply is a role change somebody
     * will retry, and the retry is what produces the duplicate audit row.
     *
     * @param expiresAt when non-null, a time-boxed grant. Preferred for every staff role
     * @param justification recorded on the grant row and in the audit trail. Required by the caller
     * @return true when a grant was created or replaced
     */
    boolean grantRole(UUID userId, Role role, UUID grantedBy, Instant expiresAt,
                      String justification, Instant now);

    /**
     * Revokes a role.
     *
     * <p>A hard delete, because {@code identity_user_role} has no {@code revoked_at} and adding one
     * would create a second definition of "holds this role" for every query to get wrong. The history
     * lives in {@code security_audit_event}, which is append-only and is where an investigation looks
     * anyway.
     *
     * @return true when a grant existed and was removed
     */
    boolean revokeRole(UUID userId, Role role, Instant now);

    /** Aggregate counts for the operations dashboard. No row-level data leaves the module. */
    AccountTotals totals(Instant now);

    // ------------------------------------------------------------------ types

    /**
     * An account as an administrator sees it.
     *
     * @param staff  whether the account is flagged staff on the user row. Distinct from holding a staff
     *               role, and the two can disagree — which is itself worth seeing
     * @param lastActiveAt last authenticated request, not last meaningful action. See
     *                     {@code UserRepository.countActiveSince}
     */
    record AdminAccount(
            UUID userId,
            String handle,
            String displayName,
            NexoraPrincipal.AccountState state,
            NexoraPrincipal.AgeBand ageBand,
            String accountType,
            String region,
            String locale,
            boolean staff,
            boolean restrictedProcessing,
            Instant lastActiveAt,
            Instant createdAt
    ) {
    }

    /**
     * @param active whether the grant is live now. Computed rather than left to the reader, because a
     *               lapsed grant and a live one look identical apart from a timestamp comparison that
     *               a client would have to get right
     */
    record RoleGrant(
            UUID grantId,
            Role role,
            UUID grantedBy,
            Instant grantedAt,
            Instant expiresAt,
            String justification,
            boolean active
    ) {
    }

    record StaffMember(
            UUID userId,
            String handle,
            String displayName,
            NexoraPrincipal.AccountState state,
            List<RoleGrant> grants
    ) {
    }

    /**
     * @param byState every state, including the ones with zero accounts. A missing key and a zero are
     *                different claims and a dashboard should not have to guess which it is looking at
     */
    record AccountTotals(
            long total,
            java.util.Map<NexoraPrincipal.AccountState, Long> byState,
            long registeredLast24h,
            long registeredLast7d,
            long activeLast24h,
            long activeLast7d,
            long activeLast30d,
            long staffAccounts
    ) {
    }
}
