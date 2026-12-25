package com.nexora.users.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.users.api.AccountSecurity;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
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

    /**
     * How long a download URL lives.
     *
     * <p>Fifteen minutes, which is what {@code PRIVACY_MODEL.md} §7 specifies and also happens to be
     * {@code S3ObjectStorage}'s hard ceiling — so asking for longer would be silently clamped rather than
     * honoured, and a comment claiming an hour would be wrong.
     *
     * <p>Long enough that a large archive on a slow connection finishes downloading, since the signature is
     * checked when the request starts rather than throughout. Short enough that a URL copied out of a shared
     * screen or a chat log is dead before anybody acts on it — which matters more here than anywhere else in the
     * system, because this URL is a bearer capability for a complete copy of an account.
     */
    private static final Duration DOWNLOAD_URL_TTL = Duration.ofMinutes(15);

    private final DataRequestRepository requests;
    private final AccountDirectory accounts;
    private final AccountSecurity accountSecurity;
    private final ObjectStoragePort storage;
    private final NexoraProperties properties;
    private final Clock clock;
    private final RateLimiter rateLimiter;
    private final ExportPartStore parts;
    private final com.nexora.platform.event.DomainEventPublisher events;

    public AccountLifecycleService(DataRequestRepository requests,
                                   AccountDirectory accounts,
                                   AccountSecurity accountSecurity,
                                   ObjectStoragePort storage,
                                   NexoraProperties properties,
                                   Clock clock,
                                   RateLimiter rateLimiter,
                                   ExportPartStore parts,
                                   com.nexora.platform.event.DomainEventPublisher events) {
        this.events = events;
        this.parts = parts;
        this.requests = requests;
        this.accounts = accounts;
        this.accountSecurity = accountSecurity;
        this.storage = storage;
        this.properties = properties;
        this.clock = clock;
        this.rateLimiter = rateLimiter;
    }

    /**
     * The bucket export archives live in.
     *
     * <p>Never defaults to the media bucket. That bucket is CDN-backed and world-readable by design, so putting an
     * account archive in it would be a disclosure rather than a misconfiguration — the kind that looks like it is
     * working perfectly.
     */
    private String exportsBucket() {
        String bucket = properties.storage().exportsBucket();
        if (bucket == null || bucket.isBlank()) {
            throw new IllegalStateException("nexora.storage.exports-bucket is not configured");
        }
        return bucket;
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
        try {
            // The read above is a friendly fast path, not a concurrency guarantee. Flush the partial
            // unique index check here, before deactivation or session revocation.
            requests.saveAndFlush(request);
        } catch (DataIntegrityViolationException failure) {
            if (!DataRequestRepository.isOpenDeletionConflict(failure)) {
                throw failure;
            }
            // This transaction must roll back; do not query the winning row in an aborted transaction.
            throw new NexoraException(ErrorCode.CONFLICT, "Your account is already scheduled for deletion.");
        }

        // Deactivate now. The effect the person wants — being gone — happens immediately; only the
        // irreversible part waits.
        accounts.transitionState(actor.userId(), NexoraPrincipal.AccountState.DELETION_PENDING,
                reason == null || reason.isBlank() ? "deletion requested by owner" : "owner: " + reason,
                now);
        events.publish(new com.nexora.users.api.AccountLifecycleEvents.UserDeletionRequested(
                Uuid7.generate(), actor.userId(), request.getId(), request.getGraceEndsAt(), now));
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
        // Hold the deletion row until cancellation and account reactivation commit together. If the
        // worker acquired it first, the current status below refuses cancellation.
        DataRequestEntity request = requests.findOpenDeletionForUpdate(actor.userId())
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
        // The owner's account row is the serialization point for first/repeated owner requests.
        // Check live eligibility and then look up open work, not a capped page of mixed history.
        var state = accounts.lockStateForSecurityChange(actor.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!state.canAuthenticate()) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        if (state != NexoraPrincipal.AccountState.ACTIVE
                && state != NexoraPrincipal.AccountState.DELETION_PENDING
                && state != NexoraPrincipal.AccountState.SUSPENDED) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
        Optional<DataRequestEntity> queued = requests.findOpenExports(actor.userId(), Limit.of(1)).stream()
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

    /**
     * Mints a short-lived download URL for a finished export, after confirming the caller's password.
     *
     * <h2>Why a password and not the step-up the privacy model asks for</h2>
     * {@code PRIVACY_MODEL.md} §7 specifies that this download requires a stepped-up session. It cannot, today,
     * and shipping it would have produced an unsatisfiable control — the same defect this codebase already found
     * in the staff MFA gate.
     *
     * <p>{@code MfaService#stepUp} verifies a second factor. An account with no TOTP secret and no passkey has no
     * factor to assert, so it can never open a step-up window — and that is most accounts, since MFA is optional
     * for an ordinary user. Requiring step-up here would mean the majority of people could request an export,
     * watch it complete, and be refused the download with an error telling them to do something they have no way
     * of doing. A check that always denies is indistinguishable from a check that is working, which is what makes
     * that failure mode expensive to find.
     *
     * <p>So the control is a password confirmation, which every account can satisfy. It buys the property the
     * privacy model was actually after: a stolen access token on its own is not enough to walk away with a
     * complete copy of somebody's account. It is the same reasoning, and the same mechanism, as
     * {@link #requestDeletion} — and for the same reason, it is metered before the hash is verified, because an
     * Argon2 verify on a session-authenticated route is a CPU amplifier.
     *
     * <p>When step-up becomes universally satisfiable — a password-backed step-up, or mandatory MFA — this should
     * become {@code stepUpMinutes = 15} on the route and the password parameter should go. Recorded in
     * {@code TODO.md} rather than left as a silent divergence from the document.
     *
     * <h2>Why the URL is minted per request rather than stored</h2>
     * {@code privacy_data_request} holds the storage <em>key</em>, never a signed URL. A signed URL is a bearer
     * capability: whoever holds it can download a complete copy of the account, without a session, until it
     * expires. Storing one would mean the capability outlives the check that produced it, and returning it from
     * the request list would put it in every client's cache and every proxy log that logs response bodies.
     *
     * <p>So this is a separate call, it re-checks ownership, and the URL it returns lives for minutes. The cost is
     * one extra round trip on a screen somebody visits once.
     *
     * <h2>Three refusals, and why one of them is not a 404</h2>
     * A request id belonging to somebody else is {@code NOT_FOUND} — the repository scopes the lookup to the
     * caller, so a foreign id and a nonexistent one are indistinguishable, which is the same rule the rest of the
     * codebase follows.
     *
     * <p>An export that is still being produced is {@code CONFLICT}, not {@code NOT_FOUND}. Here the distinction
     * leaks nothing (it is the caller's own request) and it is the difference between a client that polls and a
     * client that shows an error. An expired archive is {@code GONE}, which is the one refusal a person can act
     * on: ask again.
     *
     * @throws NexoraException {@code NOT_FOUND}, {@code CONFLICT} while still being produced, {@code GONE} once
     *         the seven days have elapsed
     */
    @Transactional(readOnly = true)
    public ExportDownload downloadExport(NexoraPrincipal actor, UUID requestId, String password) {
        return downloadExport(actor, requestId, password, 1);
    }

    /**
     * One part of a finished export. Each part is its own capability: a separate call, the same password check, and a
     * URL for that part's object only, so a link to part 2 is not a link to the export.
     *
     * @param part 1-based. Part 1 of a single-part export is the whole archive, exactly as before parts existed
     * @throws NexoraException {@code NOT_FOUND} for a part the export does not have, plus every refusal of
     *         {@link #downloadExport(NexoraPrincipal, UUID, String)}
     */
    @Transactional(readOnly = true)
    public ExportDownload downloadExport(NexoraPrincipal actor, UUID requestId, String password, int part) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.PASSWORD_CONFIRM, RateLimiter.userKey(actor.userId()));

        if (!accountSecurity.confirmsPassword(actor.userId(), password)) {
            log.info("Export download refused for {}: password confirmation failed", actor.userId());
            throw new NexoraException(ErrorCode.INVALID_CREDENTIALS);
        }

        // Looked up after the password check, so a wrong password and an unknown request id are not
        // distinguishable by timing or by which error arrives first.
        DataRequestEntity request = requests.findOwnExport(requestId, actor.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        Instant now = clock.instant();
        if (!request.isExportDownloadable(now)) {
            if (request.getStatus().isTerminal()) {
                // Produced and since deleted, or refused. Either way asking again is the remedy, and GONE is the
                // status that says so rather than implying the request never existed.
                throw new NexoraException(ErrorCode.GONE,
                        "That export is no longer available. You can request a new one.");
            }
            throw new NexoraException(ErrorCode.CONFLICT,
                    "Your export is still being prepared. Check back shortly.");
        }

        // An export from before parts has no part rows: it is one part, described by the request row.
        List<ExportPartStore.StoredPart> stored = parts.list(requestId);
        int partCount = stored.isEmpty() ? 1 : stored.size();
        if (part < 1 || part > partCount) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        ExportPartStore.StoredPart chosen = stored.isEmpty() ? null : stored.get(part - 1);
        String key = chosen == null ? request.getExportObjectKey() : chosen.objectKey();
        byte[] manifestHash = chosen == null ? request.getManifestHash() : chosen.manifestHash();

        ObjectStoragePort.PresignedRead read = storage.presignRead(exportsBucket(), key, DOWNLOAD_URL_TTL);

        log.info("Export {} part {}/{} download URL issued to {}", requestId, part, partCount, actor.userId());

        return new ExportDownload(
                requestId,
                read.url(),
                read.expiresAt(),
                request.getExportExpiresAt(),
                manifestHash == null ? null : HexFormat.of().formatHex(manifestHash),
                part,
                partCount,
                chosen == null ? null : chosen.byteSize());
    }

    /**
     * Exact own open deletion, separate from the capped mixed history shown on the account page.
     * Read current committed identity state and the ledger from the same database snapshot. Neither the
     * authentication-time state nor a page of history proves absence, and this is not a lock or a promise
     * that the same request stays cancellable when a later mutation starts.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Optional<OpenDeletionStatus> ownOpenDeletionStatus(NexoraPrincipal actor) {
        UUID actorId = actor.userId();
        var current = accounts.findById(actorId)
                .filter(account -> actorId.equals(account.userId()) && account.state().canAuthenticate())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        var open = requests.findOpenDeletions(actorId, Limit.of(2));
        if (open.isEmpty() && current.state() != NexoraPrincipal.AccountState.DELETION_PENDING) {
            return Optional.empty();
        }
        if (open.size() != 1) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        var request = open.getFirst();
        if (!actorId.equals(request.getUserId())
                || request.getRequestType() != DataRequestEntity.RequestType.DELETION) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        OpenDeletionPhase phase = switch (request.getStatus()) {
            case RECEIVED -> OpenDeletionPhase.RECEIVED;
            case VERIFIED -> OpenDeletionPhase.VERIFIED;
            case IN_PROGRESS -> OpenDeletionPhase.IN_PROGRESS;
            default -> throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        };
        return Optional.of(new OpenDeletionStatus(request.getId(), phase, request.getGraceEndsAt(),
                request.isCancellable()));
    }

    public enum OpenDeletionPhase { RECEIVED, VERIFIED, IN_PROGRESS }

    public record OpenDeletionStatus(UUID requestId, OpenDeletionPhase phase, Instant effectiveAt,
                                     boolean cancellable) {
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
                        request.isExportDownloadable(now) ? partCountOf(request) : null,
                        // The reason a request failed is shown. A failed export whose reason the person cannot
                        // see is a request they will simply make again, and again.
                        request.getFailureReason(),
                        request.getCreatedAt(),
                        request.getCompletedAt()))
                .toList();
    }

    private int partCountOf(DataRequestEntity request) {
        int stored = parts.list(request.getId()).size();
        return stored == 0 ? 1 : stored;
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
     * @param url              a short-lived signed URL. Treated as a credential: never logged, and the record's
     *                         {@code toString} does not print it
     * @param urlExpiresAt     when the link stops working — minutes away
     * @param archiveExpiresAt when the archive itself is deleted — days away. Both are returned because they mean
     *                         different things to a client: the first decides whether to re-request a link, the
     *                         second is what the screen tells the person
     * @param manifestSha256   hex digest of the archive's manifest, so the person can verify what they downloaded
     */
    public record ExportDownload(UUID requestId, String url, Instant urlExpiresAt,
                                 Instant archiveExpiresAt, String manifestSha256,
                                 int part, int partCount, Long partBytes) {
        @Override
        public String toString() {
            return "ExportDownload[requestId=%s, urlExpiresAt=%s]".formatted(requestId, urlExpiresAt);
        }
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
            /** Parts in the downloadable archive; null when nothing is downloadable. */
            Integer exportPartCount,
            String failureReason,
            Instant createdAt,
            Instant completedAt
    ) {
    }
}
