package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.CredentialRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDate;
import java.util.List;

/**
 * Registration.
 *
 * <h2>The response is identical whether or not an account was created</h2>
 * A signup with an address that already belongs to a verified account creates nothing, notifies the real
 * owner, and returns exactly what a successful signup returns. Any observable difference — a distinct
 * error, a different status, a measurably different latency — turns the endpoint into a "does this person
 * have an account here" lookup, which is a privacy failure regardless of what else the platform does
 * ({@code THREAT_MODEL.md} T-16).
 *
 * <p>Handle collisions are the deliberate exception. A handle is public by construction: anyone can
 * check it by visiting a profile URL, so refusing with {@code HANDLE_TAKEN} discloses nothing and saves
 * the user from a dead end.
 *
 * <h2>Mail is sent inside the transaction, on purpose</h2>
 * If delivery fails, the transaction rolls back and no account is created. That is the right direction:
 * an account whose verification code was never sent is unusable, has an unverifiable contact point, and
 * blocks the address from being registered properly later. Better to fail the signup and let the user
 * retry.
 */
@Service
public class RegistrationService {

    private static final Logger log = LoggerFactory.getLogger(RegistrationService.class);

    private final AccountDirectory accounts;
    private final CredentialRepository credentials;
    private final PasswordHasher passwordHasher;
    private final PasswordPolicy passwordPolicy;
    private final OtpService otp;
    private final AuthMailer mailer;
    private final RateLimiter rateLimiter;
    private final Clock clock;

    public RegistrationService(AccountDirectory accounts,
                              CredentialRepository credentials,
                              PasswordHasher passwordHasher,
                              PasswordPolicy passwordPolicy,
                              OtpService otp,
                              AuthMailer mailer,
                              RateLimiter rateLimiter,
                              Clock clock) {
        this.accounts = accounts;
        this.credentials = credentials;
        this.passwordHasher = passwordHasher;
        this.passwordPolicy = passwordPolicy;
        this.otp = otp;
        this.mailer = mailer;
        this.rateLimiter = rateLimiter;
        this.clock = clock;
    }

    /**
     * Registers an account by email.
     *
     * @return where the code was sent and how long it lasts. Never whether an account was created
     */
    @Transactional
    public RegistrationResult register(RegisterCommand command, ClientContext client) {
        // Fails CLOSED. Signup is the entry point for bulk account creation, and being briefly
        // unavailable is far better than permitting an unmetered registration burst (adr/0003).
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.SIGNUP_PER_IP,
                        RateLimiter.ipKey(client.ipAddress())),
                RateLimiter.Bucket.of(RateLimitPolicy.SIGNUP_PER_SUBNET,
                        RateLimiter.subnetKey(client.ipAddress()))));

        // Validated before anything is written, and before the handle is checked, so a weak password
        // never leaves a half-built account behind.
        passwordPolicy.validate(command.password(), command.handle(), command.email());

        AccountDirectory.ProvisionResult provisioned = accounts.provision(
                new AccountDirectory.ProvisionCommand(
                        command.handle(),
                        command.displayName(),
                        command.email(),
                        command.birthDate(),
                        command.region(),
                        command.countryCode(),
                        command.locale(),
                        command.timezone(),
                        client.ipAddress(),
                        client.deviceIdHash(),
                        command.clientFingerprint()));

        if (!provisioned.wasCreated()) {
            // The address belongs to a verified account. Tell its owner; tell the caller nothing.
            mailer.sendDuplicateSignupNotice(command.email(), command.locale());
            log.info("Signup for an already-verified address; owner notified, nothing created");
            return uniformResult(command.email());
        }

        credentials.save(new CredentialEntity(
                provisioned.userId(),
                passwordHasher.hash(command.password()),
                passwordHasher.currentParams(),
                clock.instant()));

        OtpService.IssuedCode code = otp.issue(
                provisioned.userId(),
                OtpChallengeEntity.Purpose.EMAIL_VERIFICATION,
                OtpChallengeEntity.Channel.EMAIL,
                command.email(),
                OtpService.EMAIL_VERIFICATION_TTL);

        // Last statement in the transaction. A delivery failure rolls the whole thing back.
        mailer.sendEmailVerificationCode(
                command.email(), code.code(), code.validFor(), command.locale());

        log.info("Registered account {} pending email verification", provisioned.userId());
        return uniformResult(command.email());
    }

    /**
     * Re-sends the verification code.
     *
     * <p>Returns the same result for an unknown address, an already-verified address and a genuine
     * resend. The rate limiter is the control that stops this being a free mail relay.
     */
    @Transactional
    public RegistrationResult resendEmailVerification(String email, String locale,
                                                      ClientContext client) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.OTP_SEND, RateLimiter.accountKey(email));

        if (accounts.isEmailTakenByVerifiedAccount(email)) {
            // Already verified. Nothing to resend, and saying so would confirm the account exists.
            log.debug("Verification resend for an already-verified address; nothing sent");
            return uniformResult(email);
        }

        java.util.Optional<java.util.UUID> pendingAccount = accounts.pendingAccountIdForEmail(email);
        if (pendingAccount.isEmpty()) {
            // No account is waiting on this address. Send nothing, and still return the same shape:
            // a distinct response here would be an existence check with no rate cost.
            log.debug("Verification resend for an address with no pending account; nothing sent");
            return uniformResult(email);
        }

        OtpService.IssuedCode code = otp.issue(
                pendingAccount.get(),
                OtpChallengeEntity.Purpose.EMAIL_VERIFICATION,
                OtpChallengeEntity.Channel.EMAIL,
                email,
                OtpService.EMAIL_VERIFICATION_TTL);

        mailer.sendEmailVerificationCode(email, code.code(), code.validFor(), locale);
        return uniformResult(email);
    }

    private static RegistrationResult uniformResult(String email) {
        return new RegistrationResult(
                maskEmail(email),
                OtpService.EMAIL_VERIFICATION_TTL,
                "EMAIL");
    }

    /**
     * Masks an address for display: {@code p***a@gmail.com}.
     *
     * <p>Echoed back so the user can spot a typo in the address they just typed, without the response
     * becoming a way to read an address the caller did not already know.
     */
    static String maskEmail(String email) {
        if (email == null) {
            return null;
        }
        int at = email.indexOf('@');
        if (at <= 0) {
            return "***";
        }
        String local = email.substring(0, at);
        String domain = email.substring(at);
        if (local.length() <= 2) {
            return "*".repeat(local.length()) + domain;
        }
        return local.charAt(0) + "*".repeat(Math.min(5, local.length() - 2))
                + local.charAt(local.length() - 1) + domain;
    }

    /**
     * @param handle            desired handle
     * @param displayName       Unicode display name
     * @param email             contact address
     * @param password          plaintext, validated then hashed, never stored or logged
     * @param birthDate         required; under-13 is refused
     * @param region            {@code EU_UK} | {@code IN} | {@code US_STATE} | {@code ROW}
     * @param clientFingerprint coarse client fingerprint for registration clustering, may be null
     */
    public record RegisterCommand(
            String handle,
            String displayName,
            String email,
            String password,
            LocalDate birthDate,
            String region,
            /** ISO-3166 alpha-2, optional. Overrides {@code region} when present — see {@code CountryRegions}. */
            String countryCode,
            String locale,
            String timezone,
            String clientFingerprint
    ) {
        /** Never prints the password or the email. */
        @Override
        public String toString() {
            return "RegisterCommand[handle=%s, region=%s, locale=%s]"
                    .formatted(handle, region, locale);
        }
    }

    /**
     * @param destinationHint masked address, so the user can spot their own typo
     * @param validFor        how long the code lasts
     * @param channel         {@code EMAIL} today; {@code SMS} when a provider is configured
     */
    public record RegistrationResult(String destinationHint, Duration validFor, String channel) {
    }
}
