package com.nexora.auth.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.PhoneNumber;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.outbound.SmsProperties;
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
 * A phone number on your own account, and signing in with it.
 *
 * <h2>Adding or changing a number</h2>
 * Two calls, like the email change: {@link #requestNumber} texts a code to the new number and
 * {@link #confirmNumber} redeems it. A number is written to {@code identity_phone} only once its code is redeemed,
 * so there is no such thing as an unconfirmed number on an account.
 *
 * <p>Both calls confirm it is really the owner first ({@link #confirmIdentity}): a fresh step-up when the account
 * has a second factor, and the current password when it does not. Adding a number adds a way to sign in, so a
 * stolen session must not be enough to do it — and asking for a step-up an account cannot perform would make the
 * feature unusable for most people.
 *
 * <p>Replacing a number is a contact change: the seven-day cooling period applies and an
 * {@code identity_contact_change} row records it. A first number is a verification and does neither.
 *
 * <h2>Signing in</h2>
 * {@link #requestSignIn} texts a code to a verified number and answers identically whether or not the number
 * belongs to anybody — it issues a challenge either way, so the database work matches too. {@link #completeSignIn}
 * redeems it and continues exactly as a correct password would: an account with TOTP or a passkey is still asked
 * for it. A texted code proves possession of a SIM, which is exactly what a SIM swap transfers.
 *
 * <h2>Cost and abuse</h2>
 * Every text is billed. Numbers outside {@code nexora.sms.allowed-prefixes} are refused before anything is sent,
 * and every send is metered per number and per IP ({@link RateLimitPolicy#SMS_SEND_PER_NUMBER}), fail-closed.
 */
@Service
public class PhoneService {

    private static final Logger log = LoggerFactory.getLogger(PhoneService.class);

    private static final String CHANNEL_PHONE = "PHONE";

    private final OtpService otp;
    private final AccountDirectory accounts;
    private final AuthTexts texts;
    private final AuthMailer mailer;
    private final SessionService sessions;
    private final LoginService login;
    private final OwnerConfirmation owner;
    private final RateLimiter rateLimiter;
    private final SmsProperties sms;
    private final DomainEventPublisher events;
    private final Clock clock;
    private final SmsGate gate;

    public PhoneService(OtpService otp, AccountDirectory accounts, AuthTexts texts, AuthMailer mailer,
                        SessionService sessions, LoginService login, OwnerConfirmation owner,
                        RateLimiter rateLimiter, SmsProperties sms,
                        DomainEventPublisher events, Clock clock, SmsGate gate) {
        this.gate = gate;
        this.otp = otp;
        this.accounts = accounts;
        this.texts = texts;
        this.mailer = mailer;
        this.sessions = sessions;
        this.login = login;
        this.owner = owner;
        this.rateLimiter = rateLimiter;
        this.sms = sms;
        this.events = events;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ status

    /**
     * @param available        whether this deployment can text at all; when false the client hides the feature
     * @param number           the verified number, masked, or null
     * @param confirmWith      {@code password} or {@code step-up}: what {@link #confirmIdentity} will ask for, so
     *                         the client can collect it up front rather than failing once first
     * @param allowedPrefixes  the country prefixes we can text, for the client's hint text; empty means any
     */
    public record Status(boolean available, String number, String lastDigits,
                         String confirmWith, List<String> allowedPrefixes) {
    }

    @Transactional(readOnly = true)
    public Status status(NexoraPrincipal actor) {
        Optional<PhoneNumber> phone = texts.available() ? accounts.verifiedPhone(actor.userId()) : Optional.empty();
        return new Status(texts.available(),
                phone.map(PhoneNumber::masked).orElse(null),
                phone.map(p -> p.lastDigits(2)).orElse(null),
                owner.method(actor.userId()),
                sms.allowedPrefixes());
    }

    // ------------------------------------------------------------------ add / change / remove

    /**
     * @param changeId null for a first number; otherwise the contact-change record {@link #confirmNumber} closes
     */
    public record Requested(UUID changeId, Duration validFor, String notice) {
    }

    public record Completed(int otherSessionsEnded) {
    }

    /**
     * Texts a code to a number the caller wants on their account.
     *
     * <p>A number that already belongs to another account gets nothing, and the response is the same — otherwise any
     * signed-in account could test any number for membership, which is the disclosure contact discovery is built to
     * prevent.
     */
    @Transactional
    public Requested requestNumber(NexoraPrincipal actor, String rawPhone, String currentPassword,
                                   ClientContext client) {
        requireAvailable();
        UUID userId = actor.userId();
        Instant now = clock.instant();
        PhoneNumber phone = sendable(PhoneNumber.parse(rawPhone, "phone"));

        confirmIdentity(actor, currentPassword, now);
        meterSend(phone, client, userId);

        Optional<PhoneNumber> current = accounts.verifiedPhone(userId);
        if (current.filter(phone::equals).isPresent()) {
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED, "That's the number you're already using.");
        }

        UUID changeId = null;
        if (current.isPresent()) {
            requireOutsideCoolingPeriod(userId, now);
            changeId = accounts.recordContactChangeRequest(userId, CHANNEL_PHONE, phone.e164(), now);
        }

        if (accounts.isPhoneTakenByVerifiedAccount(phone)) {
            log.info("Phone request for account {} targets a number verified elsewhere; no code sent", userId);
            return new Requested(changeId, OtpService.DEFAULT_TTL, uniformNotice());
        }

        OtpService.IssuedCode code = otp.issue(userId, OtpChallengeEntity.Purpose.PHONE_VERIFICATION,
                OtpChallengeEntity.Channel.SMS, phone.e164(), OtpService.DEFAULT_TTL);
        texts.sendPhoneVerificationCode(phone.e164(), code.code(), code.validFor(), actor.locale());
        log.info("Phone verification code sent for account {}", userId);
        return new Requested(changeId, code.validFor(), uniformNotice());
    }

    /**
     * Redeems the code and puts the number on the account. Ends every other session, like an email change, and
     * tells the account's email address.
     */
    @Transactional
    public Completed confirmNumber(NexoraPrincipal actor, UUID changeId, String rawPhone, String code,
                                   String currentPassword, ClientContext client) {
        requireAvailable();
        UUID userId = actor.userId();
        Instant now = clock.instant();
        PhoneNumber phone = PhoneNumber.parse(rawPhone, "phone");

        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.accountKey(userId.toString())),
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.ipKey(client.ipAddress()))));
        confirmIdentity(actor, currentPassword, now);

        boolean replacing = accounts.verifiedPhone(userId).isPresent();
        if (replacing) {
            if (changeId == null) {
                // Without the change record the cooling period and the audit row would both be skipped.
                throw NexoraException.validation("changeId", "REQUIRED",
                        "Start the change again: this request is missing its reference.");
            }
            requireOutsideCoolingPeriod(userId, now);
        }

        OtpChallengeEntity challenge = otp.verify(OtpChallengeEntity.Purpose.PHONE_VERIFICATION, phone.e164(), code);
        if (challenge.getUserId() == null || !challenge.getUserId().equals(userId)) {
            log.warn("Phone confirmation for account {} presented a code issued to another account", userId);
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        accounts.replaceVerifiedPhone(userId, replacing ? changeId : null, phone, now);
        int ended = sessions.revokeAllOthers(actor, false);

        accounts.primaryEmailAddress(userId).ifPresent(address ->
                mailer.sendPhoneChangeAlert(address, true, phone.lastDigits(2), actor.locale()));
        events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                userId, com.nexora.auth.api.SecurityEvents.Kind.PHONE_NUMBER_CHANGED, ended, now));

        log.info("Phone number {} on account {}; {} other session(s) ended",
                replacing ? "changed" : "added", userId, ended);
        return new Completed(ended);
    }

    /** Takes the number off the account. It can no longer be used to sign in. */
    @Transactional
    public void removeNumber(NexoraPrincipal actor, String currentPassword) {
        UUID userId = actor.userId();
        Instant now = clock.instant();
        confirmIdentity(actor, currentPassword, now);

        if (accounts.primaryEmailAddress(userId).isEmpty()) {
            // A phone-first account has no email: the number is its only recovery channel (password reset by text,
            // new-device codes, phone sign-in). Removing it would leave an account nobody can recover, so it can be
            // replaced — requestNumber/confirmNumber — but not removed.
            throw new NexoraException(ErrorCode.CONFLICT,
                    "This number is how you get back into your account, so it can't be removed. "
                            + "You can change it to a different number instead.");
        }

        PhoneNumber removed = accounts.removePhone(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        accounts.primaryEmailAddress(userId).ifPresent(address ->
                mailer.sendPhoneChangeAlert(address, false, removed.lastDigits(2), actor.locale()));
        events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                userId, com.nexora.auth.api.SecurityEvents.Kind.PHONE_NUMBER_CHANGED, now));
        log.info("Phone number removed from account {}", userId);
    }

    // ------------------------------------------------------------------ sign in

    public record SignInRequested(Duration validFor, String notice) {
    }

    /**
     * Texts a sign-in code to a verified number. The answer is the same whether or not the number is on an account.
     */
    @Transactional
    public SignInRequested requestSignIn(String rawPhone, ClientContext client) {
        requireAvailable();
        PhoneNumber phone = sendable(PhoneNumber.parse(rawPhone, "phone"));
        meterSend(phone, client, null);

        Optional<AccountDirectory.Account> account = accounts.findByVerifiedPhone(phone)
                .filter(found -> found.state().canAuthenticate());

        // Issued whether or not there is an account, so both branches do the same writes. A challenge with no user
        // can never be redeemed — completeSignIn refuses it — and nobody receives its code.
        OtpService.IssuedCode code = otp.issue(account.map(AccountDirectory.Account::userId).orElse(null),
                OtpChallengeEntity.Purpose.PHONE_SIGN_IN, OtpChallengeEntity.Channel.SMS, phone.e164(),
                OtpService.DEFAULT_TTL);
        account.ifPresent(found ->
                texts.sendSignInCode(phone.e164(), code.code(), code.validFor(), found.locale()));

        return new SignInRequested(code.validFor(),
                "If that number is on a " + mailer.productName() + " account, we've texted it a sign-in code.");
    }

    /** Redeems a sign-in code. Continues to the second factor when the account has one. */
    @Transactional
    public LoginOutcome completeSignIn(String rawPhone, String code, ClientContext client) {
        requireAvailable();
        PhoneNumber phone = PhoneNumber.parse(rawPhone, "phone");

        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.accountKey(numberKey(phone))),
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.ipKey(client.ipAddress()))));

        OtpChallengeEntity challenge = otp.verify(OtpChallengeEntity.Purpose.PHONE_SIGN_IN, phone.e164(), code);
        UUID userId = challenge.getUserId();
        AccountDirectory.Account account = userId == null ? null : accounts.findByVerifiedPhone(phone)
                // The number may have moved to another account between the text and the sign-in.
                .filter(found -> found.userId().equals(userId))
                .orElse(null);
        if (account == null) {
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }
        if (!account.state().canAuthenticate()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
        if (login.lockedOut(account.userId())) {
            throw NexoraException.rateLimited(LoginService.LOCKOUT_DURATION.toSeconds());
        }
        return login.firstFactorPassed(account, "sms", client);
    }

    // ------------------------------------------------------------------ controls

    void confirmIdentity(NexoraPrincipal actor, String currentPassword, Instant now) {
        owner.confirm(actor, currentPassword, now);
    }

    // The gate is shared with phone-first registration and phone recovery (SmsGate), so the allow-list and the
    // meters cannot differ between the flows. These delegates keep the call sites above unchanged.

    private void requireAvailable() {
        gate.requireAvailable();
    }

    private PhoneNumber sendable(PhoneNumber phone) {
        return gate.sendable(phone);
    }

    private void meterSend(PhoneNumber phone, ClientContext client, UUID userId) {
        gate.meterSend(phone, client, userId);
    }

    private static String numberKey(PhoneNumber phone) {
        return SmsGate.numberKey(phone);
    }

    private void requireOutsideCoolingPeriod(UUID userId, Instant now) {
        Optional<Instant> last = accounts.lastCompletedContactChange(userId, CHANNEL_PHONE);
        if (last.isEmpty()) {
            return;
        }
        Instant permittedFrom = last.get().plus(ContactChangeService.COOLING_PERIOD);
        if (!now.isBefore(permittedFrom)) {
            return;
        }
        long retryAfter = Math.max(1, Duration.between(now, permittedFrom).toSeconds());
        throw new NexoraException(ErrorCode.CONTACT_CHANGE_TOO_SOON,
                ErrorCode.CONTACT_CHANGE_TOO_SOON.defaultMessage(), List.of(),
                Map.of("retryAfterSeconds", retryAfter), null);
    }

    private static String uniformNotice() {
        return "If that number is available, we've texted it a code.";
    }
}
