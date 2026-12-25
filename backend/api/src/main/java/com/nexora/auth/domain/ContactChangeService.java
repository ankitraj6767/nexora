package com.nexora.auth.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.auth.infrastructure.PasswordResetRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Changing the email address on an account.
 *
 * <h2>Why this did not exist, and why that mattered more than it looks</h2>
 * Every primitive was already here and wired to nothing: {@code auth_otp_challenge} has permitted the
 * {@code CONTACT_CHANGE} purpose since {@code V1002}, {@code OtpChallengeEntity.Purpose.CONTACT_CHANGE} is
 * declared, and {@code Permission.USERS_CONTACT_CHANGE_OWN} has been granted to every {@code USER} since the
 * RBAC table was written. No route, no service, no table.
 *
 * <p>The consequence is larger than a missing settings screen. The email address is the <b>only</b> recovery
 * factor most accounts have, so an account whose address is inaccessible — an old employer's domain, a closed
 * provider, a typo verified once — was unrecoverable by its owner and could only be abandoned. "Change email"
 * is not a convenience feature; it is the other half of account recovery.
 *
 * <h2>Five controls, and the order they run in</h2>
 * <ol>
 *   <li><b>Step-up re-authentication</b>, enforced by the route's {@code @RequiresPermission}. Moving the
 *       address is the single most valuable action a stolen session can take, because it converts a temporary
 *       hold on an account into a permanent one.</li>
 *   <li><b>A cooling period</b> ({@link #COOLING_PERIOD}). Its job is not to stop the first change — an
 *       attacker only needs one — but to stop the address being bounced between mailboxes faster than the
 *       owner and support can react, and to guarantee the alert below lands somewhere a human still reads.</li>
 *   <li><b>Rate limits</b> on both the send and the confirm, keyed by account and by IP.</li>
 *   <li><b>An alert to the old address, on the request as well as on the completion.</b> The control that
 *       actually protects the account. Notifying only on completion would tell the owner after they had lost
 *       every way to act on it.</li>
 *   <li><b>Uniform responses.</b> A request for an address that belongs to somebody else returns exactly what a
 *       request for a free address returns, and sends nothing to it — otherwise this endpoint is an oracle for
 *       "does this person have an account", answerable for any address, from any signed-in account.</li>
 * </ol>
 *
 * <h2>Every other session is ended on success</h2>
 * Like a password change. If the change was made by an attacker the owner keeps a session; if it was made by
 * the owner the attacker loses theirs. It is the cheap half of the recovery story and it costs a legitimate
 * user one re-login.
 *
 * <h2>Phone is deliberately absent</h2>
 * {@code V1024}'s channel constraint permits {@code PHONE} and nothing here can produce it. There is no phone
 * entity, no phone repository and no SMS provider — adding a phone number does not exist yet, so changing one
 * cannot. Offering a half-working phone flow would be worse than the gap, and this is the honest shape of it
 * rather than a stub that returns {@code 501} from a screen that looks finished.
 */
@Service
public class ContactChangeService {

    private static final Logger log = LoggerFactory.getLogger(ContactChangeService.class);

    /**
     * How long after a completed change before another is permitted.
     *
     * <p>Seven days. Chosen against the alert rather than against abuse: the point is that somebody who reads
     * their email weekly still has a chance to see "your address was changed" while the previous address is
     * still the one the alert went to. A shorter window makes the alert's usefulness depend on the owner being
     * at their desk; a much longer one turns a typo into a month of being locked out of recovery.
     *
     * <p>Not configurable. A runtime-tunable security cooling period is a control an operator can switch off
     * during an incident, which is exactly when it matters.
     */
    public static final Duration COOLING_PERIOD = Duration.ofDays(7);

    private static final String CHANNEL_EMAIL = "EMAIL";

    private final OtpService otp;
    private final PasswordResetRepository resets;
    private final com.nexora.auth.infrastructure.MfaChallengeRepository mfaChallenges;
    private final AccountDirectory accounts;
    private final AuthMailer mailer;
    private final SessionService sessions;
    private final RateLimiter rateLimiter;
    private final com.nexora.platform.event.DomainEventPublisher events;
    private final Clock clock;

    public ContactChangeService(OtpService otp,
                                AccountDirectory accounts,
                                AuthMailer mailer,
                                SessionService sessions,
                                RateLimiter rateLimiter,
                                com.nexora.platform.event.DomainEventPublisher events,
                                Clock clock, PasswordResetRepository resets,
                                com.nexora.auth.infrastructure.MfaChallengeRepository mfaChallenges) {
        this.otp = otp;
        this.resets = resets;
        this.mfaChallenges = mfaChallenges;
        this.accounts = accounts;
        this.mailer = mailer;
        this.sessions = sessions;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;
    }

    /**
     * Starts a change: alerts the old address, and sends a code to the new one if it is available.
     *
     * <p>The two mails are not symmetric and the asymmetry is the design. The alert to the old address is sent
     * <b>unconditionally</b>, before anything else can fail, because it is the only message the account's real
     * owner is guaranteed to be able to read. The code to the new address is sent only if that address is free.
     *
     * <p>So an attempt to move an account onto an address that already belongs to somebody produces: an alert
     * to the owner, nothing to the target, and a response identical to the success case. The caller learns
     * nothing and the owner learns everything.
     *
     * @throws NexoraException {@code CONTACT_CHANGE_TOO_SOON} inside the cooling period,
     *         {@code CONTACT_NOT_ACCEPTED} when the address is the one already in use,
     *         {@code RATE_LIMITED} when the limiter refuses
     */
    @Transactional
    public Requested requestEmailChange(NexoraPrincipal actor, String newAddress, ClientContext client) {
        UUID userId = actor.userId();
        Instant now = clock.instant();

        // Fails CLOSED, like every other path that sends mail to a caller-chosen address. An unmetered
        // version is a mail relay with an authentication step in front of it.
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_SEND, RateLimiter.accountKey(userId.toString())),
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_SEND, RateLimiter.ipKey(client.ipAddress()))));

        String currentAddress = accounts.primaryEmailAddress(userId)
                // An account with no primary address cannot change it. Reachable in principle for an account
                // mid-deletion; treated as not-found rather than as a server error.
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));

        requireOutsideCoolingPeriod(userId, now);
        requireDifferentMailbox(userId, newAddress);

        // Sent first and outside every conditional below. If the request is refused after this point the owner
        // still hears that somebody tried, which is the fact worth knowing.
        mailer.sendContactChangeAlert(currentAddress, false, actor.locale());

        UUID changeId = accounts.recordContactChangeRequest(userId, CHANNEL_EMAIL, newAddress, now);

        if (accounts.isEmailTakenByVerifiedAccount(newAddress)) {
            // Nothing is sent to the target and the response is unchanged. The record above stays open, which
            // is correct: somebody tried to move this account onto an address they do not control, and that is
            // exactly the row an investigation wants.
            log.info("Contact change {} targets an address already verified elsewhere; no code sent", changeId);
            return new Requested(changeId, OtpService.DEFAULT_TTL, uniformNotice());
        }

        OtpService.IssuedCode code = otp.issue(
                userId,
                OtpChallengeEntity.Purpose.CONTACT_CHANGE,
                OtpChallengeEntity.Channel.EMAIL,
                newAddress,
                OtpService.DEFAULT_TTL);

        mailer.sendContactChangeCode(newAddress, code.code(), code.validFor(), actor.locale());

        log.info("Contact change {} requested for account {}", changeId, userId);
        return new Requested(changeId, code.validFor(), uniformNotice());
    }

    /**
     * Completes a change against a code proving control of the new mailbox.
     *
     * <p>The cooling period is re-checked here, not only at request time. Two requests can be outstanding at
     * once — the first mail may simply have arrived late — and checking only on the way in would let the second
     * confirmation land immediately after the first, defeating the window entirely.
     *
     * @return the number of other sessions ended, so the client can say so
     * @throws NexoraException {@code OTP_INVALID}, {@code OTP_EXPIRED},
     *         {@code CONTACT_NOT_ACCEPTED} when the address was taken between the two calls,
     *         {@code CONTACT_CHANGE_TOO_SOON}
     */
    @Transactional
    public Completed confirmEmailChange(NexoraPrincipal actor, UUID changeId, String newAddress,
                                        String code, ClientContext client) {
        UUID userId = actor.userId();
        Instant now = clock.instant();

        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.accountKey(userId.toString())),
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.ipKey(client.ipAddress()))));

        if (accounts.lockStateForSecurityChange(userId)
                .filter(NexoraPrincipal.AccountState::canWrite).isEmpty()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
        now = clock.instant();
        requireOutsideCoolingPeriod(userId, now);

        OtpChallengeEntity challenge = otp.verify(
                OtpChallengeEntity.Purpose.CONTACT_CHANGE, newAddress, code);

        if (challenge.getUserId() == null || !challenge.getUserId().equals(userId)) {
            // The code is real but was issued to a different account. Reported as an invalid code, because
            // from the caller's side that is exactly what it is, and distinguishing the two would confirm that
            // a change to this address is in flight somewhere else.
            log.warn("Contact change confirmation for account {} presented a code issued to another account",
                    userId);
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        String previousAddress =
                accounts.completePrimaryEmailChange(userId, changeId, newAddress, now);
        // A recovery proof issued before a recovery-channel change cannot remain valid. These
        // revocations commit with the address swap, and issuance/redemption takes the same owner lock.
        resets.invalidateOutstanding(userId, now);
        otp.invalidateAccountRecovery(userId, now);
        mfaChallenges.supersedeForUser(userId, now);

        // Same reasoning as a password change: if this was an attacker, the owner keeps a session; if it was
        // the owner, the attacker loses one. `revokeAllOthers` keeps the caller's own session, which is what
        // makes this survivable for a legitimate user — they are not signed out of the device they just used.
        // Quiet, because the PRIMARY_EMAIL_CHANGED alert below is the better description of the same action and
        // carries the session count with it. Two security-tab entries for one change would read as two
        // incidents.
        int endedSessions = sessions.revokeAllOthers(actor, false);

        mailer.sendContactChangeAlert(previousAddress, true, actor.locale());

        // The mail above reaches the address being left behind; this reaches the session. Both matter, and for
        // different readers: somebody who has lost the mailbox to an attacker can still see the in-app alert,
        // and somebody who has lost the session can still see the mail. Neither channel is a duplicate.
        //
        // No address in the payload, in either direction. The old one is what the mail is for and the new one is
        // on the account; a notification row holding either would put a mailbox into the data export of an
        // account that may not own it any more.
        events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                userId, com.nexora.auth.api.SecurityEvents.Kind.PRIMARY_EMAIL_CHANGED, endedSessions, now));

        log.info("Contact change {} completed for account {}; {} other session(s) ended",
                changeId, userId, endedSessions);
        return new Completed(endedSessions);
    }

    // ------------------------------------------------------------------ controls

    private void requireOutsideCoolingPeriod(UUID userId, Instant now) {
        Optional<Instant> last = accounts.lastCompletedContactChange(userId, CHANNEL_EMAIL);
        if (last.isEmpty()) {
            return;
        }
        Instant permittedFrom = last.get().plus(COOLING_PERIOD);
        if (!now.isBefore(permittedFrom)) {
            return;
        }
        long retryAfter = Math.max(1, Duration.between(now, permittedFrom).toSeconds());
        throw new NexoraException(
                ErrorCode.CONTACT_CHANGE_TOO_SOON,
                ErrorCode.CONTACT_CHANGE_TOO_SOON.defaultMessage(),
                List.of(),
                // A duration rather than a date, so the client formats it in the user's own timezone. Naming
                // the exact instant here would also disclose when the previous change happened, which is a
                // fact about an account to anybody holding a session on it.
                Map.of("retryAfterSeconds", retryAfter),
                null);
    }

    /**
     * Refuses a change to the mailbox already in use.
     *
     * <p>Asks {@code identity} rather than comparing here, and the first draft got this wrong in a way the
     * boundary test caught: it called {@code EmailEntity.normalise} directly, which reaches past
     * {@code identity.api} into the module's internals. The fix is not an import tidy-up — the folding rule
     * (lower-case, and strip dots and {@code +tags} on Gmail-family domains only) is {@code identity}'s to own,
     * and a second copy of it in {@code auth} would drift. When it drifted, this check would start accepting a
     * cosmetic change, consume the cooling period, and leave the user unable to make the real one for a week.
     */
    private void requireDifferentMailbox(UUID userId, String newAddress) {
        if (accounts.isCurrentPrimaryEmail(userId, newAddress)) {
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED,
                    "That's the address you're already using.");
        }
    }

    /**
     * The one sentence every {@code requestEmailChange} answers with.
     *
     * <p>Identical whether or not a code was sent, which is what makes the uniform response uniform. It is
     * phrased so that it is true in both cases: "if that address is available" is doing real work.
     */
    private static String uniformNotice() {
        return "If that address is available, we've sent it a confirmation code. "
                + "We've also told your current address that this was requested.";
    }

    /**
     * @param changeId   present in both outcomes, including the one where no code was sent. Withholding it in
     *                   that case would make the two responses distinguishable
     * @param validFor   how long a code lasts. A fixed product value, so publishing it discloses nothing
     */
    public record Requested(UUID changeId, Duration validFor, String notice) {
    }

    public record Completed(int otherSessionsEnded) {
    }
}
