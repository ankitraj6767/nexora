package com.nexora.admin.domain;

import com.nexora.admin.api.AdminAuditTrail;
import com.nexora.admin.api.AdminSessionAccess;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Administrative operations on a single account.
 *
 * <h2>What this module decides, and what it delegates</h2>
 * It decides <em>whether</em>: the permission is on the route, the state machine is consulted, the audit
 * row is written here, and the justification is required here. It delegates <em>doing</em>: {@code
 * identity} owns the user row and performs the transition, {@code auth} owns sessions and ends them.
 *
 * <p>The reason the audit write lives in this class rather than in the modules that perform the change is
 * that the audit row records <b>who decided</b>, and only this module knows that. {@code identity.
 * transitionState} takes no actor and deliberately does not persist its reason.
 *
 * <h2>Every method here writes an audit row before it returns</h2>
 * Not as a convention but as a transaction property: {@code AuditWriter} runs {@code MANDATORY} in the
 * caller's transaction and throws {@code AUDIT_WRITE_FAILED} on any problem, so an administrative action
 * whose audit row cannot be written does not commit. A suspension nobody can attribute is worse than a
 * suspension that failed.
 */
@Service
public class AdminUserService {

    private static final Logger log = LoggerFactory.getLogger(AdminUserService.class);

    /**
     * States an administrator may move an account to.
     *
     * <p>A deliberate subset of the state machine, and narrower than what {@code canTransitionTo} permits.
     * {@code PENDING_VERIFICATION} is unreachable by construction. {@code DELETED} is excluded because
     * deletion is a nine-step saga that erases data across every module — writing the state directly would
     * mark an account deleted while all of its content remained, which is the worst of both outcomes.
     * {@code DELETION_PENDING} is excluded for the same reason: it is the deletion workflow's entry point
     * and belongs to the workflow, not to a state-setting endpoint.
     *
     * <p>So what is left is the set an administrator actually needs: suspend, ban, reinstate, and undo a
     * deactivation.
     */
    private static final Set<NexoraPrincipal.AccountState> ADMINISTRABLE_STATES = Set.of(
            NexoraPrincipal.AccountState.ACTIVE,
            NexoraPrincipal.AccountState.SUSPENDED,
            NexoraPrincipal.AccountState.BANNED,
            NexoraPrincipal.AccountState.DEACTIVATED);

    private final AccountAdministration accounts;
    private final AccountDirectory directory;
    private final AdminSessionAccess sessions;
    private final AdminAuditTrail audit;
    private final Clock clock;

    public AdminUserService(AccountAdministration accounts,
                            AccountDirectory directory,
                            AdminSessionAccess sessions,
                            AdminAuditTrail audit,
                            Clock clock) {
        this.accounts = accounts;
        this.directory = directory;
        this.sessions = sessions;
        this.audit = audit;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ reads

    @Transactional(readOnly = true)
    public List<AccountAdministration.AdminAccount> search(String term,
                                                           NexoraPrincipal.AccountState state,
                                                           UUID beforeId, int limit) {
        return accounts.search(term, state, beforeId, limit);
    }

    /**
     * One account, with its role grants and live sessions.
     *
     * <p>Assembled here rather than left to the client as three calls, because the three are always wanted
     * together and a console that fires them separately renders a half-populated screen.
     */
    @Transactional(readOnly = true)
    public AccountDetail read(UUID userId) {
        AccountAdministration.AdminAccount account = accounts.adminView(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));

        return new AccountDetail(
                account,
                accounts.grantsFor(userId),
                sessions.sessionsOf(userId));
    }

    /**
     * The account's primary email address.
     *
     * <p>Separate from {@link #read} and separately permissioned, which is the whole point. Contact details
     * are what an administrator is most likely to look up for a reason other than the stated one, so they
     * are not folded into the ordinary read where every page view would fetch them. The route requires a
     * justification header and this method writes an audit row naming the field read.
     */
    @Transactional
    public ContactDetails readContact(NexoraPrincipal actor, UUID userId, String justification) {
        // Confirm the account exists before recording a read of it, so a probe for a nonexistent id does
        // not leave an audit row implying somebody's contact details were looked at.
        accounts.adminView(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));

        String email = directory.primaryEmailAddress(userId).orElse(null);

        audit.recordContactRead(actor, userId, List.of("email"), justification);
        log.warn("Contact details for {} read by {} ({})", userId, actor.userId(), justification);

        return new ContactDetails(userId, email);
    }

    // ------------------------------------------------------------------ writes

    /**
     * Moves an account to a new state.
     *
     * @throws NexoraException {@code UNPROCESSABLE} for a state outside {@link #ADMINISTRABLE_STATES},
     *         {@code CONFLICT} when the state machine refuses the transition, {@code USER_NOT_FOUND}
     */
    @Transactional
    public AccountAdministration.AdminAccount changeState(NexoraPrincipal actor, UUID userId,
                                                          NexoraPrincipal.AccountState target,
                                                          String reason) {
        return transition(actor, userId, target, reason, false);
    }

    /**
     * Applies a ban that a second person approved ({@code ApprovalService}). The approver is the actor: theirs is the
     * decision that made it take effect, and the approval row records the requester.
     */
    @Transactional
    AccountAdministration.AdminAccount applyApprovedBan(NexoraPrincipal approver, UUID userId, String reason) {
        return transition(approver, userId, NexoraPrincipal.AccountState.BANNED, reason, true);
    }

    private AccountAdministration.AdminAccount transition(NexoraPrincipal actor, UUID userId,
                                                          NexoraPrincipal.AccountState target,
                                                          String reason, boolean approvedBan) {
        if (!ADMINISTRABLE_STATES.contains(target)) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "That account state cannot be set from here.");
        }

        // The authorization of a state decision, its before-state and audit must describe one current
        // account row. Approval execution already owns its approval row before entering this method;
        // a direct state write never acquires an approval row here.
        var lockedState = directory.lockStateForSecurityChange(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        AccountAdministration.AdminAccount before = accounts.adminView(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        if (before.state() != lockedState || !userId.equals(before.userId())) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        if (target == NexoraPrincipal.AccountState.BANNED && !approvedBan
                && lockedState != NexoraPrincipal.AccountState.BANNED) {
            throw new NexoraException(ErrorCode.APPROVAL_REQUIRED,
                    "Banning an account needs a second approver. Request it at /api/v1/admin/approvals.");
        }

        if (before.userId().equals(actor.userId())) {
            // Refused outright. An administrator banning themselves is either a mistake or an attempt to
            // escape a review, and in both cases the account that could undo it is the one being disabled.
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "You cannot change your own account state from here.");
        }

        Instant now = clock.instant();

        if (before.state() == target) {
            // identity.transitionState is idempotent and would return silently. Returning early here too,
            // and NOT writing an audit row: a row saying "changed from SUSPENDED to SUSPENDED" is noise in
            // the one log that has to stay readable.
            log.info("Account {} is already {}; nothing to change", userId, target);
            return before;
        }

        // identity owns identity_user.state and owns the state machine, so the transition goes through the
        // directory. It throws CONFLICT when the move is illegal, and it invalidates the principal cache so
        // the new state is effective on the next request rather than within the cache TTL.
        //
        // Called before the audit write, so a refused transition leaves no row claiming it happened.
        directory.transitionState(userId, target, reason, now);

        audit.recordAccountStateChange(actor, userId, before.state(), target, reason);

        // A banned account must not keep working sessions. Done after the state change and inside the same
        // transaction: the state is what the authorization layer reads on the next request, and the session
        // revocation is what stops the current access token being usable for its remaining lifetime.
        int endedSessions = 0;
        if (target == NexoraPrincipal.AccountState.BANNED
                || target == NexoraPrincipal.AccountState.SUSPENDED) {
            endedSessions = sessions.revokeAllSessions(userId, "ACCOUNT_" + target.name());
            if (endedSessions > 0) {
                audit.recordSessionRevocation(actor, userId, null, endedSessions,
                        "state change to " + target.name());
            }
        }

        log.warn("Account {} moved {} -> {} by {} ({}); {} session(s) ended",
                userId, before.state(), target, actor.userId(), reason, endedSessions);

        AccountAdministration.AdminAccount after = accounts.adminView(userId)
                .orElseThrow(() -> new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE));
        if (!userId.equals(after.userId()) || after.state() != target) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return after;
    }

    /** Ends one of the account's sessions. */
    @Transactional
    public boolean revokeSession(NexoraPrincipal actor, UUID userId, UUID sessionId, String reason) {
        boolean ended = sessions.revokeSession(userId, sessionId, reason);
        if (!ended) {
            // 404 rather than a false response body. An id that is not this account's live session is
            // indistinguishable from one that does not exist, which is what stops the id space being
            // probed across accounts.
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        audit.recordSessionRevocation(actor, userId, sessionId, 1, reason);
        return true;
    }

    /** Ends every session on the account. */
    @Transactional
    public int revokeAllSessions(NexoraPrincipal actor, UUID userId, String reason) {
        accounts.adminView(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));

        int ended = sessions.revokeAllSessions(userId, reason);
        // Recorded even when zero. "Somebody ordered every session ended and there were none" is a
        // different fact from "nobody ordered it", and only the first is interesting during an incident.
        audit.recordSessionRevocation(actor, userId, null, ended, reason);
        return ended;
    }

    // ------------------------------------------------------------------ types

    public record AccountDetail(
            AccountAdministration.AdminAccount account,
            List<AccountAdministration.RoleGrant> roles,
            List<AdminSessionAccess.AdminSession> sessions
    ) {
    }

    /** @param email null when the account has no primary email row, which is possible for a tombstone */
    public record ContactDetails(UUID userId, String email) {
        /** Never prints the address: this object exists because the address is sensitive. */
        @Override
        public String toString() {
            return "ContactDetails[userId=%s, email withheld]".formatted(userId);
        }
    }
}
