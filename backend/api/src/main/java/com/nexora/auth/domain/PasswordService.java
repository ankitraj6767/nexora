package com.nexora.auth.domain;

import com.nexora.auth.api.SecurityEvents;
import com.nexora.auth.infrastructure.CredentialRepository;
import com.nexora.auth.infrastructure.PasswordResetRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.PhoneNumber;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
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
import java.util.Optional;
import java.util.UUID;

/**
 * Password change and password reset.
 *
 * <h2>Reset always returns the same thing</h2>
 * A request for an unknown address sends no email and returns exactly what a request for a real address
 * returns. This is the one place where doing nothing is the correct implementation of a feature: any
 * observable difference makes the endpoint an account-existence lookup ({@code THREAT_MODEL.md} T-02).
 *
 * <h2>Changing a password ends other sessions, but not this one</h2>
 * Every other session and every refresh lineage is revoked. The current session survives. Signing someone
 * out of the device they are holding, one second after they did the responsible thing, teaches them not to
 * do it again — and the device they are using is the one we have just re-verified.
 *
 * <h2>Outstanding reset tokens are invalidated after any password change</h2>
 * Otherwise a token requested by an attacker before the owner changed their password would still be a way
 * back in.
 */
@Service
public class PasswordService {

    private static final Logger log = LoggerFactory.getLogger(PasswordService.class);

    private static final Duration RESET_TOKEN_TTL = Duration.ofMinutes(30);

    private final CredentialRepository credentials;
    private final PasswordResetRepository resets;
    private final com.nexora.auth.infrastructure.MfaChallengeRepository mfaChallenges;
    private final PasswordHasher passwordHasher;
    private final PasswordPolicy passwordPolicy;
    private final AccountDirectory accounts;
    private final TokenIssuer tokenIssuer;
    private final RateLimiter rateLimiter;
    private final AuthMailer mailer;
    /**
     * Raises the {@code SECURITY_ALERT} that tells the owner their password moved.
     *
     * <p>An event rather than a call into {@code notifications}, so that a notification failure cannot fail a
     * password change. The ordering constraint is the other way round and is satisfied by the outbox: the alert
     * is durable the instant the new hash is, because both are rows in the same transaction.
     */
    private final DomainEventPublisher events;
    private final BreachedPasswordCheck breachCheck;
    private final Clock clock;
    private final OtpService otp;
    private final SmsGate smsGate;
    private final AuthTexts texts;

    public PasswordService(CredentialRepository credentials,
                           PasswordResetRepository resets,
                           PasswordHasher passwordHasher,
                           PasswordPolicy passwordPolicy,
                           AccountDirectory accounts,
                           TokenIssuer tokenIssuer,
                           RateLimiter rateLimiter,
                           AuthMailer mailer,
                           DomainEventPublisher events,
                           BreachedPasswordCheck breachCheck,
                           Clock clock,
                           OtpService otp,
                           SmsGate smsGate,
                           AuthTexts texts,
                           com.nexora.auth.infrastructure.MfaChallengeRepository mfaChallenges) {
        this.otp = otp;
        this.smsGate = smsGate;
        this.texts = texts;
        this.breachCheck = breachCheck;
        this.credentials = credentials;
        this.resets = resets;
        this.mfaChallenges = mfaChallenges;
        this.passwordHasher = passwordHasher;
        this.passwordPolicy = passwordPolicy;
        this.accounts = accounts;
        this.tokenIssuer = tokenIssuer;
        this.rateLimiter = rateLimiter;
        this.mailer = mailer;
        this.events = events;
        this.clock = clock;
    }

    /**
     * Changes the password of the signed-in account.
     *
     * @return how many other sessions were ended, so the UI can say so plainly
     * @throws NexoraException {@code INVALID_CREDENTIALS} when the current password is wrong,
     *         {@code PASSWORD_REUSED} when the new one matches the old
     */
    @Transactional
    public int changePassword(NexoraPrincipal actor, String currentPassword, String newPassword) {
        if (!lockRecoverable(actor.userId())) {
            throw new NexoraException(ErrorCode.INVALID_CREDENTIALS);
        }
        Instant now = clock.instant();

        CredentialEntity credential = credentials.findById(actor.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.INVALID_CREDENTIALS));

        if (!passwordHasher.matches(currentPassword, credential.getPasswordHash())) {
            // Re-verifying the current password is not redundant with the session: it defends the
            // window where a device is unlocked and unattended.
            log.info("Password change refused for {}: current password incorrect", actor.userId());
            throw new NexoraException(ErrorCode.INVALID_CREDENTIALS);
        }

        if (passwordHasher.matches(newPassword, credential.getPasswordHash())) {
            throw new NexoraException(ErrorCode.PASSWORD_REUSED);
        }

        AccountDirectory.Account account = accounts.findById(actor.userId()).orElseThrow();
        passwordPolicy.validate(newPassword, account.handle(),
                accounts.primaryEmailAddress(actor.userId()).orElse(null));
        BreachedPasswordCheck.Result breach = breachCheck.check(newPassword);

        credential.replaceHash(
                passwordHasher.hash(newPassword), passwordHasher.currentParams(), now);
        recordBreachCheck(credential, breach, now);
        credentials.save(credential);

        invalidateRecoveryProofs(actor.userId(), now);
        int endedSessions = tokenIssuer.revokeAllSessions(
                actor.userId(), actor.sessionId(), "PASSWORD_CHANGED");

        // The alert goes out even though this path required the current password, which means the caller was
        // almost certainly the owner. "Almost certainly" is the reason: the case it exists for is the unlocked
        // unattended device, where the attacker has the old password because the owner typed it into a browser
        // that remembered it.
        events.publish(SecurityEvents.AccountSecurityChanged.of(
                actor.userId(), SecurityEvents.Kind.PASSWORD_CHANGED, endedSessions, now));

        log.info("Password changed for {}; {} other session(s) ended", actor.userId(), endedSessions);
        return endedSessions;
    }

    /**
     * Starts a password reset.
     *
     * <p>Sends a single-use link when the address belongs to a verified account, and does nothing
     * otherwise. Either way the caller gets the same answer.
     */
    @Transactional
    public void requestReset(String email, String locale, ClientContext client) {
        // Fails CLOSED. This endpoint sends email to an attacker-chosen address, so an unmetered
        // version is both an enumeration oracle and a mail relay.
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.PASSWORD_RESET, RateLimiter.accountKey(email)),
                RateLimiter.Bucket.of(RateLimitPolicy.PASSWORD_RESET,
                        RateLimiter.ipKey(client.ipAddress()))));

        Optional<AccountDirectory.Account> account = accounts.findByVerifiedEmail(email);
        if (account.isEmpty()) {
            log.debug("Password reset requested for an unknown address; nothing sent");
            return;
        }
        UUID userId = account.get().userId();
        // A concurrent credential/contact change cannot leave a newly issued proof for an old
        // verified address: acquire the identity-owned security lock, then resolve the address again.
        if (!lockRecoverable(userId) || accounts.findByVerifiedEmail(email)
                .filter(found -> found.userId().equals(userId)).isEmpty()) {
            log.debug("Password reset requested for a non-current or non-authenticable account; nothing sent");
            return;
        }
        Instant now = clock.instant();

        // Only the newest link works. Otherwise every "resend" adds another live way in.
        resets.invalidateOutstanding(userId, now);

        String token = Hashing.randomToken();
        resets.save(new PasswordResetEntity(
                Uuid7.generate(),
                userId,
                Hashing.sha256(token),
                client.ipAddress(),
                now,
                now.plus(RESET_TOKEN_TTL)));

        mailer.sendPasswordResetLink(email, token, RESET_TOKEN_TTL, locale);
        log.info("Password reset link sent for {}", userId);
    }

    /**
     * Completes a reset.
     *
     * <p>Ends <b>every</b> session, including any the requester might currently hold. A reset is the
     * response to "I have lost control of this account", so the only safe assumption is that some live
     * session belongs to someone else.
     *
     * @throws NexoraException {@code TOKEN_INVALID} or {@code TOKEN_EXPIRED}
     */
    @Transactional
    public void confirmReset(String token, String newPassword) {
        Instant now = clock.instant();

        PasswordResetEntity reset = resets.findByTokenHash(Hashing.sha256(token))
                .orElseThrow(() -> new NexoraException(ErrorCode.TOKEN_INVALID));

        if (reset.getUsedAt() != null) {
            log.info("Password reset token {} replayed", reset.getId());
            throw new NexoraException(ErrorCode.TOKEN_INVALID);
        }
        if (!reset.isUsable(now)) {
            throw new NexoraException(ErrorCode.TOKEN_EXPIRED);
        }

        UUID userId = reset.getUserId();
        if (!lockRecoverable(userId)) {
            throw new NexoraException(ErrorCode.TOKEN_INVALID);
        }
        AccountDirectory.Account account = accounts.findById(userId)
                .orElseThrow(() -> new NexoraException(ErrorCode.TOKEN_INVALID));
        // Also protects links created before this invalidation rule was deployed.
        if (accounts.lastCompletedContactChange(userId, "EMAIL")
                .filter(changed -> changed.isAfter(reset.getCreatedAt())).isPresent()) {
            throw new NexoraException(ErrorCode.TOKEN_INVALID);
        }
        now = clock.instant();
        if (!reset.getExpiresAt().isAfter(now)) {
            throw new NexoraException(ErrorCode.TOKEN_EXPIRED);
        }
        // The token may have been consumed/superseded while this transaction awaited the owner
        // lock. The conditional claim sees the database, not the entity loaded before the wait.
        // It commits with the password; a refused policy rolls the claim back for a corrected retry.
        if (resets.claimUsable(reset.getId(), now) != 1) {
            throw new NexoraException(ErrorCode.TOKEN_INVALID);
        }

        applyReset(account, newPassword, now);
    }

    // ------------------------------------------------------------------ reset by phone

    /**
     * Texts a password-reset code to a verified number: recovery for an account whose recovery channel is its phone,
     * which is every phone-first account.
     *
     * <p>The phone counterpart of {@link #requestReset}, with the same shape: metered per number and per IP (the
     * reset meter and the SMS meters, all fail-closed), refused outside the SMS prefix allow-list, and identical for a
     * known and an unknown number. A challenge is issued in both branches so both do the same writes; only a number on
     * an account that can sign in is texted. Uses the {@code ACCOUNT_RECOVERY} purpose, so a recovery code can never be
     * redeemed as a sign-in code or the reverse.
     *
     * <p>Also how a passwordless phone-first account sets its first password: {@link #confirmPhoneReset} creates the
     * credential when there is none, exactly as the email reset does.
     */
    @Transactional
    public void requestPhoneReset(String rawPhone, String locale, ClientContext client) {
        smsGate.requireAvailable();
        PhoneNumber phone = smsGate.sendable(PhoneNumber.parse(rawPhone, "phone"));
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.PASSWORD_RESET,
                        RateLimiter.accountKey(SmsGate.numberKey(phone))),
                RateLimiter.Bucket.of(RateLimitPolicy.PASSWORD_RESET,
                        RateLimiter.ipKey(client.ipAddress()))));
        smsGate.meterSend(phone, client, null);

        Optional<AccountDirectory.Account> account = lockCurrentPhoneAccount(phone);

        OtpService.IssuedCode code = otp.issue(account.map(AccountDirectory.Account::userId).orElse(null),
                OtpChallengeEntity.Purpose.ACCOUNT_RECOVERY, OtpChallengeEntity.Channel.SMS, phone.e164(),
                OtpService.DEFAULT_TTL);
        if (account.isEmpty()) {
            log.debug("Phone password reset requested for a number with no usable account; nothing sent");
            return;
        }
        texts.sendPasswordResetCode(phone.e164(), code.code(), code.validFor(),
                locale == null || locale.isBlank() ? account.get().locale() : locale);
        log.info("Phone password reset code sent for {}", account.get().userId());
    }

    /**
     * Redeems a texted reset code and sets the new password. Same consequences as {@link #confirmReset}: every session
     * ends, outstanding email reset links die, and a {@code PASSWORD_RESET} security event is published.
     *
     * @throws NexoraException {@code OTP_INVALID} for a wrong or expired code, or when the number has moved to another
     *         account since the code was sent
     */
    @Transactional
    public void confirmPhoneReset(String rawPhone, String code, String newPassword, ClientContext client) {
        smsGate.requireAvailable();
        PhoneNumber phone = PhoneNumber.parse(rawPhone, "phone");
        smsGate.meterVerify(phone, client);

        // Serialize this account's recovery proof with password/email changes before the OTP
        // ledger consumes it. The unknown-number path still verifies and returns the same code error.
        Optional<AccountDirectory.Account> locked = lockCurrentPhoneAccount(phone);
        OtpChallengeEntity challenge = otp.verify(OtpChallengeEntity.Purpose.ACCOUNT_RECOVERY, phone.e164(), code);
        UUID userId = challenge.getUserId();
        AccountDirectory.Account account = userId == null ? null : locked
                // The number may have moved to another account between the text and the reset.
                .filter(found -> found.userId().equals(userId))
                .flatMap(owner -> accounts.findByVerifiedPhone(phone)
                        .filter(current -> current.userId().equals(owner.userId())))
                .orElse(null);
        if (account == null) {
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }
        applyReset(account, newPassword, clock.instant());
    }

    /**
     * The part of a reset that does not depend on how ownership was proven: policy, breach check, the credential write
     * (created when the account had none), killing outstanding links, ending every session, and the security event.
     */
    private void applyReset(AccountDirectory.Account account, String newPassword, Instant now) {
        UUID userId = account.userId();
        passwordPolicy.validate(newPassword, account.handle(),
                accounts.primaryEmailAddress(userId).orElse(null));
        BreachedPasswordCheck.Result breach = breachCheck.check(newPassword);

        CredentialEntity credential = credentials.findById(userId)
                .orElseGet(() -> new CredentialEntity(
                        userId,
                        passwordHasher.hash(newPassword),
                        passwordHasher.currentParams(),
                        now));
        credential.replaceHash(
                passwordHasher.hash(newPassword), passwordHasher.currentParams(), now);
        recordBreachCheck(credential, breach, now);
        credentials.save(credential);

        invalidateRecoveryProofs(userId, now);

        int ended = tokenIssuer.revokeAllSessions(userId, null, "PASSWORD_RESET");

        // A distinct kind from PASSWORD_CHANGED, because this path did not require the old password. It is the
        // step somebody who has taken the mailbox (or the number) uses, so it is the more alarming of the two and
        // must not be rendered with the same sentence.
        events.publish(SecurityEvents.AccountSecurityChanged.of(
                userId, SecurityEvents.Kind.PASSWORD_RESET, ended, now));

        log.info("Password reset completed for {}; {} session(s) ended", userId, ended);
    }

    private boolean lockRecoverable(UUID userId) {
        return accounts.lockStateForSecurityChange(userId)
                .filter(NexoraPrincipal.AccountState::canAuthenticate).isPresent();
    }

    private Optional<AccountDirectory.Account> lockCurrentPhoneAccount(PhoneNumber phone) {
        Optional<AccountDirectory.Account> found = accounts.findByVerifiedPhone(phone);
        if (found.isEmpty()) return Optional.empty();
        UUID owner = found.get().userId();
        if (!lockRecoverable(owner)) return Optional.empty();
        return accounts.findByVerifiedPhone(phone).filter(current -> current.userId().equals(owner));
    }

    private void invalidateRecoveryProofs(UUID userId, Instant now) {
        resets.invalidateOutstanding(userId, now);
        otp.invalidateAccountRecovery(userId, now);
        mfaChallenges.supersedeForUser(userId, now);
    }

    /**
     * {@code breach_checked_at} describes the <em>current</em> hash, so a new password that could not be checked
     * clears it rather than inheriting the previous password's check.
     */
    private static void recordBreachCheck(CredentialEntity credential, BreachedPasswordCheck.Result breach,
                                          Instant now) {
        credential.markBreachChecked(breach == BreachedPasswordCheck.Result.CHECKED ? now : null);
    }
}
