package com.nexora.users.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitRestrictedState;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.users.domain.AccountLifecycleService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Deactivating, deleting and exporting your own account.
 *
 * <h2>Every route here is scoped to the caller</h2>
 * No path variable, no {@code userId} in a body. A staff member who needs to act on somebody else's account does
 * it through the moderation surface, where it is a decision with a reason, a reviewer and an audit trail. Adding
 * an optional {@code userId} here would create a second, quieter path to the same destructive effect.
 *
 * <h2>Why deletion takes a password and deactivation does not</h2>
 * Deletion is the one irreversible thing on this controller, so it asks for the current password. Deactivation is
 * reversible by signing in and is sometimes what somebody reaches for while being harassed — friction there
 * lands at the worst possible moment. {@code AccountSecurity} explains why a password rather than a step-up.
 *
 * <h2>{@code 202}, not {@code 200}, for deletion and export</h2>
 * Both record a request that a worker completes. A {@code 200} would say the work is done, and for a deletion
 * that is a claim we would be making twenty-nine days early.
 */
@RestController
@RequestMapping("/api/v1/users/me")
public class AccountLifecycleController {

    private final AccountLifecycleService lifecycle;

    public AccountLifecycleController(AccountLifecycleService lifecycle) {
        this.lifecycle = lifecycle;
    }

    /**
     * Deactivates the account and signs out everywhere.
     *
     * <p>{@code 200} rather than {@code 202}: unlike deletion, this is finished when the call returns.
     */
    @PostMapping("/deactivate")
    @RequiresPermission(value = Permission.USERS_ACCOUNT_DEACTIVATE_OWN, audited = true)
    public DeactivateResponse deactivate(@Valid @RequestBody(required = false) ReasonRequest request) {
        int ended = lifecycle.deactivate(CurrentPrincipal.require(),
                request == null ? null : request.reason());
        // The session count is returned because the client has just invalidated its own tokens and needs to
        // know it must go back to the sign-in screen rather than retry.
        return new DeactivateResponse(ended, true);
    }

    /**
     * Schedules deletion, deactivating the account immediately.
     *
     * @throws com.nexora.platform.error.NexoraException {@code INVALID_CREDENTIALS} when the password is wrong,
     *         {@code CONFLICT} when a deletion is already scheduled, {@code RATE_LIMITED} after repeated
     *         password failures
     */
    @PostMapping("/deletion")
    @RequiresPermission(value = Permission.USERS_ACCOUNT_DELETE_OWN, audited = true)
    @ResponseStatus(HttpStatus.ACCEPTED)
    public DeletionResponse requestDeletion(@Valid @RequestBody DeletionRequest request) {
        AccountLifecycleService.DeletionScheduled scheduled = lifecycle.requestDeletion(
                CurrentPrincipal.require(), request.password(), request.reason());
        return new DeletionResponse(
                scheduled.requestId(), scheduled.effectiveAt(), scheduled.deactivatedNow());
    }

    /**
     * Calls off a scheduled deletion.
     *
     * <p>Carries {@link PermitRestrictedState} because it must. Requesting a deletion moves the account to
     * {@code DELETION_PENDING}, which cannot write — so without the carve-out this route would exist, hold the
     * right permission, and refuse the only people who could ever need it. That is the failure mode the
     * annotation was added for.
     *
     * <p>Takes no password, unlike requesting one. The worst outcome of an unwanted cancellation is that an
     * account survives.
     */
    @DeleteMapping("/deletion")
    @RequiresPermission(value = Permission.USERS_ACCOUNT_DELETE_OWN, audited = true)
    @PermitRestrictedState(value = NexoraPrincipal.AccountState.DELETION_PENDING,
            because = "Being able to cancel is the entire purpose of the grace period, and the state that "
                    + "the grace period puts the account into is one that cannot write.")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void cancelDeletion() {
        lifecycle.cancelDeletion(CurrentPrincipal.require());
    }

    /**
     * Asks for a copy of everything.
     *
     * <p>Reachable while a deletion is pending, and that is the point: the last thing somebody wants before their
     * account is destroyed is their data, and a right that switches off the moment you exercise the other one is
     * not much of a right. Also reachable while suspended, for the same reason the appeal right is
     * ({@code MODERATION_SYSTEM.md} §7 rung 8).
     */
    @PostMapping("/export")
    @RequiresPermission(value = Permission.USERS_ACCOUNT_EXPORT_OWN, audited = true)
    @PermitRestrictedState(
            value = {NexoraPrincipal.AccountState.DELETION_PENDING,
                    NexoraPrincipal.AccountState.SUSPENDED},
            because = "Getting your data out is most urgent exactly when the account is about to be destroyed "
                    + "or has been restricted. A data right that switches off under restriction is not one.")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public ExportResponse requestExport() {
        AccountLifecycleService.ExportScheduled scheduled =
                lifecycle.requestExport(CurrentPrincipal.require());
        return new ExportResponse(scheduled.requestId(), scheduled.status(), scheduled.created());
    }

    /**
     * Mints a short-lived download link for a finished export, after confirming the caller's password.
     *
     * <h2>A {@code POST} for something that reads</h2>
     * Deliberate, and the reason is the password in the body. A {@code GET} cannot carry one without putting it in
     * a query string, where it lands in access logs, browser history and referrers. This route is also not
     * idempotent in the way a {@code GET} promises: each call mints a fresh capability.
     *
     * <h2>Why a password and not the step-up the privacy model specifies</h2>
     * {@code PRIVACY_MODEL.md} §7 asks for a stepped-up session. Step-up requires asserting a second factor, and
     * an ordinary account may have none — so requiring it would refuse the majority of people with an error
     * telling them to do something they cannot do. {@code AccountLifecycleService#downloadExport} has the full
     * argument, and {@code TODO.md} records the divergence rather than leaving it silent.
     *
     * <p>Separate from the request list on purpose. The URL is a bearer capability for a complete copy of the
     * account, so it is minted per call, lives for minutes, and never appears in a list response that a client
     * caches or a proxy logs.
     *
     * <p>Carries the same restricted-state carve-out as requesting the export. Somebody whose account is about to
     * be deleted needs to be able to collect what they asked for, and a right that lets you request a copy and not
     * download it is not a right.
     *
     * @throws com.nexora.platform.error.NexoraException {@code INVALID_CREDENTIALS} when the password is wrong,
     *         {@code NOT_FOUND} for an unknown or foreign request id, {@code CONFLICT} while the archive is still
     *         being produced, {@code GONE} once it has expired
     */
    @PostMapping("/export/{requestId}/download")
    @RequiresPermission(value = Permission.USERS_ACCOUNT_EXPORT_OWN, audited = true)
    @PermitRestrictedState(
            value = {NexoraPrincipal.AccountState.DELETION_PENDING,
                    NexoraPrincipal.AccountState.SUSPENDED},
            because = "A right that lets you request a copy of your data and then refuses to hand it over is "
                    + "not a right. Same reasoning as requesting the export.")
    public ExportDownloadResponse downloadExport(
            @PathVariable UUID requestId,
            // Optional and additive: omitted means part 1, which for a single-part export is the whole archive, so a
            // client that never heard of parts keeps working unchanged. partCount in the response says whether to ask
            // for more.
            @org.springframework.web.bind.annotation.RequestParam(name = "part", required = false) Integer part,
            @Valid @RequestBody ExportDownloadRequest request) {
        AccountLifecycleService.ExportDownload download = lifecycle.downloadExport(
                CurrentPrincipal.require(), requestId, request.password(), part == null ? 1 : part);
        return new ExportDownloadResponse(
                download.requestId(),
                download.url(),
                download.urlExpiresAt(),
                download.archiveExpiresAt(),
                download.manifestSha256(),
                download.part(),
                download.partCount(),
                download.partBytes());
    }

    /**
     * The caller's export and deletion history.
     *
     * <p>This is how a client learns there is a pending deletion and when it takes effect — signing in does not
     * cancel one, so the banner that offers to cancel is rendered from here.
     */
    @GetMapping("/data-requests")
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public List<RequestResponse> myRequests() {
        return lifecycle.myRequests(CurrentPrincipal.require()).stream()
                .map(view -> new RequestResponse(
                        view.requestId(),
                        view.type(),
                        view.status(),
                        view.effectiveAt(),
                        view.cancellable(),
                        view.downloadable(),
                        view.downloadExpiresAt(),
                        view.exportPartCount(),
                        view.failureReason(),
                        view.createdAt(),
                        view.completedAt()))
                .toList();
    }

    /** Exact own open deletion, not inferred from a page of account history. */
    @GetMapping("/deletion-status")
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public ResponseEntity<OwnDeletionStatusResponse> ownDeletionStatus() {
        var request = lifecycle.ownOpenDeletionStatus(CurrentPrincipal.require());
        var response = request
                .map(open -> new OwnDeletionStatusResponse(DeletionLookup.OPEN, open))
                .orElseGet(() -> new OwnDeletionStatusResponse(DeletionLookup.NONE, null));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore().cachePrivate()).body(response);
    }

    public enum DeletionLookup { OPEN, NONE }

    public record OwnDeletionStatusResponse(DeletionLookup state, AccountLifecycleService.OpenDeletionStatus request) {
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param reason optional and free-text. Recorded in the log line only — see
     *               {@code AccountDirectory#transitionState} for why it is not stored
     */
    public record ReasonRequest(@Size(max = 500) String reason) {
    }

    /**
     * @param password the caller's current password. Required: see the class comment
     */
    public record DeletionRequest(
            @NotBlank @Size(max = 200) String password,
            @Size(max = 500) String reason
    ) {
        /** Never prints the password. This record can reach a validation log line. */
        @Override
        public String toString() {
            return "DeletionRequest[reason=%s]".formatted(reason == null ? "" : "provided");
        }
    }

    /**
     * @param sessionsEnded how many sessions were revoked, so the client knows to return to sign-in rather
     *                      than retry with tokens it still holds
     */
    public record DeactivateResponse(int sessionsEnded, boolean signedOutEverywhere) {
    }

    /**
     * @param effectiveAt      when it becomes irreversible. Present so a client can name the date instead of
     *                         saying "soon"
     * @param deactivatedNow   always true — the account is hidden immediately
     */
    public record DeletionResponse(UUID requestId, Instant effectiveAt, boolean deactivatedNow) {
    }

    /**
     * @param created false when an export was already queued and this returned that one
     */
    public record ExportResponse(UUID requestId, String status, boolean created) {
    }

    /**
     * @param password the caller's current password. See the route comment for why this is not a step-up
     */
    public record ExportDownloadRequest(@NotBlank @Size(max = 200) String password) {
        /** Never prints the password. This record can reach a validation log line. */
        @Override
        public String toString() {
            return "ExportDownloadRequest[password=provided]";
        }
    }

    /**
     * @param url              signed, and valid for minutes. Never logged
     * @param urlExpiresAt     when the link dies
     * @param archiveExpiresAt when the archive is deleted from storage. Different from the above by days, and it
     *                         is the one to show the person
     * @param manifestSha256   so they can check the archive they downloaded is the one we produced — this part's
     *                         manifest, for a multi-part export
     * @param part             which part the URL fetches, 1-based
     * @param partCount        how many parts the export has; 1 for every export that fits one archive
     * @param partBytes        this part's size, when known (null for an export produced before parts existed)
     */
    public record ExportDownloadResponse(UUID requestId, String url, Instant urlExpiresAt,
                                         Instant archiveExpiresAt, String manifestSha256,
                                         int part, int partCount, Long partBytes) {
        /** Never prints the URL. This record can reach a log line through a generic response interceptor. */
        @Override
        public String toString() {
            return "ExportDownloadResponse[requestId=%s, urlExpiresAt=%s]"
                    .formatted(requestId, urlExpiresAt);
        }
    }

    public record RequestResponse(
            UUID requestId,
            String type,
            String status,
            Instant effectiveAt,
            boolean cancellable,
            boolean downloadable,
            Instant downloadExpiresAt,
            /** How many parts the export's archive has, while it is downloadable; null otherwise. */
            Integer exportPartCount,
            String failureReason,
            Instant createdAt,
            Instant completedAt
    ) {
    }
}
