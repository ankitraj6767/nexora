package com.nexora.users.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.users.api.AccountSecurity;
import com.nexora.users.infrastructure.DataRequestRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Deactivation, deletion and export — the three things a person can do to their own account.
 *
 * <h2>Deactivation and deletion are different products, not two strengths of one</h2>
 * Deactivating hides the account and is instantly reversible by signing in. Deleting destroys it after a grace
 * period. Offering only the second is how a platform loses somebody who wanted a break; offering only the first
 * is how it keeps data somebody asked it to destroy.
 *
 * <p>So the deletion flow deliberately deactivates <em>first</em> and then waits. The effect a person wants
 * immediately — to be gone from the product — happens at once, and the irreversible part happens in thirty days.
 * Somebody who changes their mind signs in and cancels — explicitly, with {@link #cancelDeletion}, rather than
 * having the sign-in quietly do it for them. Somebody who does not gets what they asked for.
 *
 * <h2>Deletion confirms the password; deactivation confirms nothing</h2>
 * That asymmetry is the point. Deactivation is reversible and is sometimes what a person reaches for while being
 * harassed, so friction there is friction applied at the worst possible moment. Deletion is the one action on
 * this class that somebody holding a stolen session could use to destroy an account outright, so it asks for the
 * password — see {@link AccountSecurity} for why it asks for a password rather than a step-up.
 *
 * <h2>Neither the export nor the destruction happens in the request</h2>
 * {@link #requestExport} and {@link #requestDeletion} record a row and return. Producing an export reads most of
 * an account's data and a deletion is a multi-step destructive saga; doing either inside an HTTP request would
 * hold a connection for as long as it takes and, worse, would make a client timeout indistinguishable from a
 * half-finished deletion. {@link AccountDeletionWorker} and {@link DataExportWorker} do the work and are
 * resumable.
 */
@Service
public class AccountLifecycleService {

    private static final Logger log = LoggerFactory.getLogger(AccountLifecycleService.class);

    /** How many past requests {@link #myRequests} returns. Enough to see history, bounded so it is one page. */
    private static final int HISTORY_LIMIT = 20;

    private final DataRequestRepository requests;
    private final AccountDirectory accounts;
    private final AccountSecurity accountSecurity;
    private final Clock clock;
    private final RateLimiter rateLimiter;

    public AccountLifecycleService(DataRequestRepository requests,
                                   AccountDirectory accounts,
                                   AccountSecurity accountSecurity,
                                   Clock clock,
                                   RateLimiter rateLimiter) {
        this.requests = requests;
        this.accounts = accounts;
        this.accountSecurity = accountSecurity;
        this.clock = clock;
        this.rateLimiter = rateLimiter;
    }

    // ------------------------------------------------------------------ deactivation

    /**
     * Deactivates the account.
     *
     * <p>Removes it from discovery, ends every session, and keeps everything. Reversed by signing in, which is
     * why there is no separate "reactivate" endpoint: requiring one would mean somebody who deactivated has to
     * reach a screen they cannot reach without signing in.
     *
     * <p>Idempotent. Deactivating an already-deactivated account is a no-op rather than a conflict, because the
     * caller's intent is already satisfied and an error would be pedantry.
     *
     * @return how many sessions were ended
     */
    @Transactional
    public int deactivate(NexoraPrincipal actor, String reason) {
        AccountDirectory.Account account = requireAccount(actor.userId());

        if (account.state() == NexoraPrincipal.AccountState.DEACTIVATED) {
            log.debug("Account {} is already deactivated", actor.userId());
            return 0;
        }

        accounts.transitionState(actor.userId(), NexoraPrincipal.AccountState.DEACTIVATED,
                reason == null || reason.isBlank() ? "deactivated by owner" : "owner: " + reason,
                clock.instant());

        // Every session, including this one. A deactivated account still signed in somewhere is not
        // deactivated — and the caller expects to be signed out, because that is what the button says.
        int revoked = accountSecurity.revokeAllSessions(actor.userId(), "ACCOUNT_DEACTIVATED");

        log.info("Account {} deactivated ({} session(s) ended)", actor.userId(), revoked);
        return revoked;
    }

    /*
     * Reactivation is NOT here. It lives in auth's LoginService, because signing in is the only way to
     * reactivate and the login path already holds the account. Putting it here would have meant a port from
     * auth into users.domain for a single AccountDirectory#transitionState call that auth can already make.
     */

    // ------------------------------------------------------------------ deletion

    /**
     * Requests deletion.
     *
     * <p>Deactivates immediately and schedules the destructive work for thirty days' time. Returns the date so
     * the client can say exactly when it becomes irreversible — "we'll delete your account on 27 September" is a
     * promise; "your account will be deleted soon" is a source of anxiety and support tickets.
     *
     * @param password the caller's current password. See the class comment
     * @throws NexoraException {@code INVALID_CREDENTIALS} when the password is wrong, {@code CONFLICT} when a
     *         deletion is already pending
     */
    @Transactional
    public DeletionScheduled requestDeletion(NexoraPrincipal actor, String password, String reason) {
        // Metered before the hash is verified. The Argon2 verify is the expensive part, so an unmetered
        // endpoint that performs one per call is a CPU amplifier — and this one is reachable by anybody with a
        // session, unlike the login path.
        rateLimiter.consumeOrThrow(RateLimitPolicy.PASSWORD_CONFIRM,
                RateLimiter.userKey(actor.userId()));

        if (!accountSecurity.confirmsPassword(actor.userId(), password)) {
            log.info("Deletion refused for {}: password confirmation failed", actor.userId());
            throw new NexoraException(ErrorCode.INVALID_CREDENTIALS);
        }

        Optional<DataRequestEntity> existing = requests.findOpenDeletion(actor.userId());
        if (existing.isPresent()) {
            // They already asked. A 409 carrying the existing date lets the client show the same screen it
            // would have shown on success, rather than an error the user cannot act on.
            throw new NexoraException(ErrorCode.CONFLICT,
                    "Your account is already scheduled for deletion.",
                    List.of(),
                    java.util.Map.of("effectiveAt",
                            String.valueOf(existing.get().getGraceEndsAt())),
                    null);
        }

        Instant now = clock.instant();
        requireAccount(actor.userId());

        DataRequestEntity request = DataRequestEntity.deletion(Uuid7.generate(), actor.userId(), now);
        requests.save(request);

        // Deactivate now. The effect the person wants — being gone — happens immediately; only the
        // irreversible part waits.
        accounts.transitionState(actor.userId(), NexoraPrincipal.AccountState.DELETION_PENDING,
                reason == null || reason.isBlank() ? "deletion requested by owner" : "owner: " + reason,
                now);
        int revoked = accountSecurity.revokeAllSessions(actor.userId(), "ACCOUNT_DELETION_REQUESTED");

        log.info("Deletion requested for {} (request={}, grace ends {}, {} session(s) ended)",
                actor.userId(), request.getId(), request.getGraceEndsAt(), revoked);

        return new DeletionScheduled(request.getId(), request.getGraceEndsAt(), true);
    }

    /**
     * Cancels a pending deletion.
     *
     * <p>No password, unlike requesting one. Cancelling is the safe direction, and requiring confirmation to
     * stop something destructive would be friction pointed the wrong way — the worst case of an unnecessary
     * cancellation is that an account survives.
     *
     * @throws NexoraException {@code NOT_FOUND} when there is no pending deletion, {@code GONE} when the grace
     *         period has already elapsed and the saga has taken it
     */
    @Transactional
    public void cancelDeletion(NexoraPrincipal actor) {
        DataRequestEntity request = requests.findOpenDeletion(actor.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        if (!request.isCancellable()) {
            throw new NexoraException(ErrorCode.GONE,
                    "Your account deletion has already started and can't be stopped.");
        }

        request.cancel();
        requests.save(request);

        accounts.transitionState(actor.userId(), NexoraPrincipal.AccountState.ACTIVE,
                "deletion cancelled by owner", clock.instant());

        log.info("Deletion request {} cancelled by {}", request.getId(), actor.userId());
    }

    // ------------------------------------------------------------------ export

    /**
     * Requests a copy of everything.
     *
     * <p>One per thirty days, fail-closed. An export reads most of an account's data and writes a file, so it is
     * the cheapest way to make the platform do a large amount of work for one HTTP call — and unlike a feed read
     * there is no legitimate reason to want two in a week.
     *
     * <p>Returns the existing request rather than a new one when one is already queued. Two exports of the same
     * account produce the same archive, so a second row would be duplicate work that also consumes the budget
     * the person may need after they have actually received the first.
     *
     * @throws NexoraException {@code RATE_LIMITED} when one was requested recently
     */
    @Transactional
    public ExportScheduled requestExport(NexoraPrincipal actor) {
        Optional<DataRequestEntity> queued = requests.findExports(actor.userId(), Limit.of(1)).stream()
                .filter(request -> !request.getStatus().isTerminal())
                .findFirst();
        if (queued.isPresent()) {
            return new ExportScheduled(queued.get().getId(), queued.get().getStatus().name(), false);
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.DATA_EXPORT, RateLimiter.userKey(actor.userId()));

        Instant now = clock.instant();
        DataRequestEntity request = DataRequestEntity.export(Uuid7.generate(), actor.userId(), now);
        requests.save(request);

        log.info("Export requested for {} (request={})", actor.userId(), request.getId());

        // No completion estimate is returned. Guessing "about ten minutes" and being wrong is worse than saying
        // it is queued: the person checks back, sees nothing, and concludes it failed.
        return new ExportScheduled(request.getId(), request.getStatus().name(), true);
    }

    /** The caller's own export and deletion history. */
    @Transactional(readOnly = true)
    public List<RequestView> myRequests(NexoraPrincipal actor) {
        Instant now = clock.instant();
        return requests.findAllForUser(actor.userId(), Limit.of(HISTORY_LIMIT)).stream()
                .map(request -> new RequestView(
                        request.getId(),
                        request.getRequestType().name(),
                        request.getStatus().name(),
                        request.getGraceEndsAt(),
                        request.isCancellable(),
                        request.isExportDownloadable(now),
                        request.getExportExpiresAt(),
                        // The reason a request failed is shown. A failed export whose reason the person cannot
                        // see is a request they will simply make again, and again.
                        request.getFailureReason(),
                        request.getCreatedAt(),
                        request.getCompletedAt()))
                .toList();
    }

    private AccountDirectory.Account requireAccount(UUID userId) {
        return accounts.findById(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
    }

    // ------------------------------------------------------------------ types

    /**
     * @param effectiveAt when the deletion becomes irreversible. Returned so a client can name the date rather
     *                    than saying "soon", which is a source of anxiety and support tickets
     * @param deactivatedNow always true: the account is hidden immediately and only the destructive part waits
     */
    public record DeletionScheduled(UUID requestId, Instant effectiveAt, boolean deactivatedNow) {
    }

    /**
     * @param created false when an export was already queued and this call returned that one. Surfaced so a
     *                client can say "already on its way" instead of implying it just started something
     */
    public record ExportScheduled(UUID requestId, String status, boolean created) {
    }

    /**
     * @param cancellable  whether the owner can still call it off
     * @param downloadable whether an export archive is currently available
     */
    public record RequestView(
            UUID requestId,
            String type,
            String status,
            Instant effectiveAt,
            boolean cancellable,
            boolean downloadable,
            Instant downloadExpiresAt,
            String failureReason,
            Instant createdAt,
            Instant completedAt
    ) {
    }
}
