package com.nexora.auth.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.PhoneNumber;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.security.api.LoginEventRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.LocalDate;
import java.util.Set;
import java.util.UUID;

/**
 * Phone-first registration: an account whose only contact — and so its recovery channel — is a verified number.
 *
 * <h2>Two steps, and the account exists only after the second</h2>
 * {@link #start} texts a code; {@link #verify} redeems it and creates the account in the same transaction, already
 * {@code ACTIVE}. Nothing is written for an unproven number beyond the one-time challenge, so an abandoned start leaves
 * no half-built account holding a handle.
 *
 * <h2>The same rules as email registration, from the same code</h2>
 * Handle, age, country/region and signup clustering run in {@code identity} through
 * {@link AccountDirectory#provisionWithVerifiedPhone}, which shares {@code provision}'s admission path. The signup
 * meter, password policy, breach check, credential write and invite attribution run through {@link SignupRules}, the
 * same component email registration and OAuth sign-up use. The prefix allow-list ({@code NEXORA_SMS_ALLOWED_PREFIXES})
 * and the per-number/per-IP SMS meters run through {@link SmsGate}, shared with phone sign-in.
 *
 * <h2>Anti-enumeration: a taken number is texted nothing</h2>
 * {@link #start} answers identically whether or not the number already belongs to an account, and issues a challenge
 * either way so both branches do the same writes. For a taken number it sends <b>nothing</b> — neither the code nor a
 * "someone tried to sign up with your number" notice. That is the safer of the two options:
 * <ul>
 *   <li>A notice is an unsolicited text to an existing member that anybody can trigger by typing their number. Even
 *       metered it is a harassment and SMS-cost lever aimed at real accounts, which a code to an unregistered number
 *       is not (that number's owner asked for nothing either way and receives one code).</li>
 *   <li>It buys no enumeration resistance: the response body is identical in both designs, and the only residual
 *       signal — provider latency — is already present on {@code POST /login/phone}, which texts only numbers that
 *       are on an account. A notice here would not remove that signal, only add cost.</li>
 *   <li>The real owner who mistakenly tries to sign up is served by the uniform copy the client shows ("already have
 *       an account? sign in with your number"), which works without us texting anyone.</li>
 * </ul>
 * The challenge for a taken number is unredeemable in practice — its code was never delivered — and {@link #verify}
 * refuses it anyway, with the same {@code OTP_INVALID} a wrong code gets.
 */
@Service
public class PhoneRegistrationService {

    private static final Logger log = LoggerFactory.getLogger(PhoneRegistrationService.class);

    /** How long a registration code lasts. The same ten minutes a sign-in code has. */
    static final Duration CODE_TTL = OtpService.DEFAULT_TTL;

    /** Recorded as the session's authentication method and on the login event. */
    private static final String AUTH_METHOD = "sms";

    private final SmsGate gate;
    private final AuthTexts texts;
    private final OtpService otp;
    private final AccountDirectory accounts;
    private final SignupRules signup;
    private final TokenIssuer tokenIssuer;
    private final LoginEventRecorder loginEvents;

    public PhoneRegistrationService(SmsGate gate,
                                    AuthTexts texts,
                                    OtpService otp,
                                    AccountDirectory accounts,
                                    SignupRules signup,
                                    TokenIssuer tokenIssuer,
                                    LoginEventRecorder loginEvents) {
        this.gate = gate;
        this.texts = texts;
        this.otp = otp;
        this.accounts = accounts;
        this.signup = signup;
        this.tokenIssuer = tokenIssuer;
        this.loginEvents = loginEvents;
    }

    /**
     * Texts a registration code, unless the number is already on an account (see the class comment).
     *
     * @return the same result for a free and a taken number
     * @throws NexoraException {@code NOT_IMPLEMENTED} with no SMS provider, {@code CONTACT_NOT_ACCEPTED} outside the
     *         prefix allow-list, {@code RATE_LIMITED} past the per-number or per-IP meter
     */
    @Transactional
    public RegistrationService.RegistrationResult start(String rawPhone, String locale, ClientContext client) {
        gate.requireAvailable();
        PhoneNumber phone = gate.sendable(PhoneNumber.parse(rawPhone, "phoneE164"));
        gate.meterSend(phone, client, null);

        boolean taken = accounts.isPhoneTakenByVerifiedAccount(phone);

        // Issued in both branches so they do the same writes. No account exists yet in either, so the challenge never
        // names one; verify() creates it.
        OtpService.IssuedCode code = otp.issue(null, OtpChallengeEntity.Purpose.PHONE_REGISTRATION,
                OtpChallengeEntity.Channel.SMS, phone.e164(), CODE_TTL);
        if (taken) {
            log.info("Phone registration started for a number already on an account; nothing sent");
        } else {
            texts.sendRegistrationCode(phone.e164(), code.code(), code.validFor(), locale);
        }
        return uniformResult(phone);
    }

    /**
     * Redeems the code and creates the account, signed in.
     *
     * <p>Order matters for what a failure costs. The code is checked first, so a wrong code spends only the
     * verification meter; everything after it runs in this transaction, so a refused handle or password rolls the
     * redemption back and the same code works on the corrected retry.
     *
     * @throws NexoraException {@code OTP_INVALID} for a wrong or expired code <em>and</em> for a number that is already
     *         on an account (indistinguishable on purpose); the handle, age, region and password refusals email
     *         registration gives
     */
    @Transactional
    public IssuedSession verify(VerifyCommand command, ClientContext client) {
        gate.requireAvailable();
        PhoneNumber phone = PhoneNumber.parse(command.phone(), "phone");
        gate.meterVerify(phone, client);

        otp.verify(OtpChallengeEntity.Purpose.PHONE_REGISTRATION, phone.e164(), command.code());

        // Past the code, so the account-creation budget is only spent by somebody who proved the number.
        signup.meter(client);

        boolean hasPassword = command.password() != null && !command.password().isEmpty();
        BreachedPasswordCheck.Result breach = hasPassword
                ? signup.checkPassword(command.password(), command.handle(), null)
                : null;

        AccountDirectory.ProvisionResult provisioned = accounts.provisionWithVerifiedPhone(
                new AccountDirectory.ProvisionCommand(
                        command.handle(),
                        command.displayName(),
                        null,
                        command.birthDate(),
                        command.region(),
                        command.countryCode(),
                        command.locale(),
                        command.timezone(),
                        client.ipAddress(),
                        client.deviceIdHash(),
                        command.clientFingerprint()),
                phone);
        if (!provisioned.wasCreated()) {
            // Only reachable by guessing the code of a challenge that was never delivered. Same answer as a wrong code.
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }
        UUID userId = provisioned.userId();

        if (hasPassword) {
            signup.storeCredential(userId, command.password(), breach);
        }
        // The number is proven, so the invite completes now: there is no later verification step to wait for.
        signup.recordAndCompleteInvite(command.inviteToken(), userId);

        IssuedSession session = tokenIssuer.openSession(userId, Set.of(AUTH_METHOD), client);
        loginEvents.record(LoginEventRecorder.Attempt.success(
                userId, AUTH_METHOD, client.ipAddress(), client.approximateCity(),
                client.deviceIdHash(), client.platform(), client.appVersion(), session.sessionId()));
        log.info("Registered phone-first account {}{}", userId, hasPassword ? "" : " without a password");
        return session;
    }

    private static RegistrationService.RegistrationResult uniformResult(PhoneNumber phone) {
        return new RegistrationService.RegistrationResult(phone.masked(), CODE_TTL, "SMS");
    }

    /**
     * @param password          optional. Without one the account signs in by texted code and can set a password later
     *                          through phone recovery ({@code POST /password/forgot/phone})
     * @param region            {@code EU_UK} | {@code IN} | {@code US_STATE} | {@code ROW}; the country overrides it
     * @param clientFingerprint coarse client fingerprint for registration clustering, may be null
     * @param inviteToken       from an invite link, may be null; never logged
     */
    public record VerifyCommand(
            String phone,
            String code,
            String handle,
            String displayName,
            String password,
            LocalDate birthDate,
            String region,
            String countryCode,
            String locale,
            String timezone,
            String clientFingerprint,
            String inviteToken
    ) {
        /** Never prints the number, the code, the password or the invite token. */
        @Override
        public String toString() {
            return "VerifyCommand[handle=%s, country=%s, locale=%s]".formatted(handle, countryCode, locale);
        }
    }
}
