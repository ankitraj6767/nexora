package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.DeviceChallengeStore;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.PhoneNumber;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.RiskScores;
import com.nexora.security.api.LoginEventRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Decides whether a password sign-in needs new-device verification, and issues the challenge.
 *
 * <h2>The policy</h2>
 * A challenge is issued when <b>all</b> of these hold (see {@link #decide}):
 * <ol>
 *   <li>the feature is enabled;</li>
 *   <li>the first factor was a password — a texted sign-in code already proves possession of the number, and an
 *       OAuth or passkey sign-in never reaches here;</li>
 *   <li>the account has no second factor enrolled. With TOTP or a passkey the MFA step is the stronger check and a
 *       second prompt would only train people to type codes;</li>
 *   <li>the device is not recognised: no device id was sent, or this device has neither completed a sign-in for the
 *       account before nor been verified through this flow;</li>
 *   <li>the account is staff (always), or its computed risk score is at or above
 *       {@code nexora.auth.device-verification.risk-threshold}.</li>
 * </ol>
 *
 * <h2>The code</h2>
 * Six digits from {@link Hashing#randomNumericCode}, sent to the verified primary email (or, for an account with no
 * email, the verified phone when texts are available). Stored as {@code SHA-256(challengeId:code)} and compared in
 * constant time; single-use; attempt-capped; bound to the device that passed the password step; superseded by the
 * next challenge. Sending is metered on {@code OTP_SEND} per account, which is fail-closed.
 */
@Component
@EnableConfigurationProperties(DeviceVerificationProperties.class)
public class DeviceChallengeIssuer {

    private static final Logger log = LoggerFactory.getLogger(DeviceChallengeIssuer.class);

    public enum Reason { STAFF_NEW_DEVICE, RISK_NEW_DEVICE, POLICY_NEW_DEVICE }

    private final DeviceChallengeStore store;
    private final AccountDirectory accounts;
    private final LoginEventRecorder loginEvents;
    private final ObjectProvider<RiskScores> risk;
    private final AuthMailer mailer;
    private final AuthTexts texts;
    private final RateLimiter rateLimiter;
    private final DeviceVerificationProperties config;
    private final Clock clock;

    public DeviceChallengeIssuer(DeviceChallengeStore store, AccountDirectory accounts,
                                 LoginEventRecorder loginEvents, ObjectProvider<RiskScores> risk, AuthMailer mailer,
                                 AuthTexts texts, RateLimiter rateLimiter, DeviceVerificationProperties config,
                                 Clock clock) {
        this.store = store;
        this.accounts = accounts;
        this.loginEvents = loginEvents;
        this.risk = risk;
        this.mailer = mailer;
        this.texts = texts;
        this.rateLimiter = rateLimiter;
        this.config = config;
        this.clock = clock;
    }

    /**
     * The pure policy. Null when no challenge is needed.
     *
     * @param riskScore 0..100, or null when the account has no assessment
     */
    static Reason decide(boolean enabled, String firstFactor, boolean hasSecondFactor, boolean deviceRecognised,
                         boolean staff, Integer riskScore, int threshold) {
        if (!enabled || !"pwd".equals(firstFactor) || hasSecondFactor || deviceRecognised) {
            return null;
        }
        if (staff) {
            return Reason.STAFF_NEW_DEVICE;
        }
        if (threshold <= 0) {
            return Reason.POLICY_NEW_DEVICE;
        }
        if (riskScore != null && riskScore >= threshold) {
            return Reason.RISK_NEW_DEVICE;
        }
        return null;
    }

    /**
     * Issues a challenge when policy asks for one.
     *
     * @param hasSecondFactor whether the account will be asked for MFA instead
     */
    public Optional<LoginOutcome.DeviceVerificationRequired> challengeIfNeeded(AccountDirectory.Account account,
                                                                              String firstFactor,
                                                                              boolean hasSecondFactor,
                                                                              ClientContext client) {
        if (!config.enabled() || !"pwd".equals(firstFactor) || hasSecondFactor) {
            return Optional.empty();
        }
        byte[] device = client.deviceIdHash();
        boolean recognised = device != null
                && (loginEvents.deviceKnown(account.userId(), device) || store.isTrusted(account.userId(), device));
        Reason reason = decide(true, firstFactor, false, recognised, account.staff(), riskScore(account.userId()),
                config.riskThreshold());
        if (reason == null) {
            return Optional.empty();
        }
        return Optional.of(issue(account, firstFactor, reason, client));
    }

    private LoginOutcome.DeviceVerificationRequired issue(AccountDirectory.Account account, String firstFactor,
                                                          Reason reason, ClientContext client) {
        Instant now = clock.instant();
        UUID userId = account.userId();
        Destination destination = destinationFor(account)
                .orElseThrow(() -> {
                    log.warn("New-device verification needed for {} but no verified contact can receive a code",
                            userId);
                    return new NexoraException(ErrorCode.UNPROCESSABLE,
                            "We couldn't send a sign-in code to this account. Contact support to sign in.");
                });
        rateLimiter.consumeOrThrow(RateLimitPolicy.OTP_SEND, RateLimiter.accountKey(userId.toString()));

        store.supersede(userId, now);
        UUID id = Uuid7.generate();
        String ticket = Hashing.randomToken();
        String code = Hashing.randomNumericCode(6);
        Instant expiresAt = now.plus(config.codeTtl());
        store.insert(new DeviceChallengeStore.Challenge(id, userId, Hashing.sha256(ticket), codeHash(id, code),
                destination.channel(), firstFactor, reason.name(), client.deviceIdHash(), truncate(client.platform(), 16),
                truncate(client.appVersion(), 20), truncate(client.ipAddress(), 45), truncate(client.userAgent(), 500),
                0, config.maxAttempts(), 0, now, expiresAt, null));
        send(destination, code, client, account.locale());

        log.info("New-device verification issued for {} ({}, via {})", userId, reason, destination.channel());
        return new LoginOutcome.DeviceVerificationRequired(ticket, destination.channel(), destination.hint(),
                expiresAt);
    }

    /** Re-sends a fresh code on an open ticket. */
    public LoginOutcome.DeviceVerificationRequired resend(DeviceChallengeStore.Challenge challenge, String ticket,
                                                          ClientContext client) {
        Instant now = clock.instant();
        if (challenge.resends() >= config.maxResends()) {
            throw NexoraException.rateLimited(Math.max(1, challenge.expiresAt().getEpochSecond() - now.getEpochSecond()));
        }
        AccountDirectory.Account account = accounts.findById(challenge.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        Destination destination = destinationFor(account)
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        rateLimiter.consumeOrThrow(RateLimitPolicy.OTP_SEND, RateLimiter.accountKey(account.userId().toString()));
        String code = Hashing.randomNumericCode(6);
        Instant expiresAt = now.plus(config.codeTtl());
        store.replaceCode(challenge.id(), codeHash(challenge.id(), code), expiresAt);
        send(destination, code, client, account.locale());
        return new LoginOutcome.DeviceVerificationRequired(ticket, destination.channel(), destination.hint(),
                expiresAt);
    }

    /** The stored form of a code. Salted with the challenge id so equal codes on two tickets hash differently. */
    static byte[] codeHash(UUID challengeId, String code) {
        return Hashing.sha256((challengeId + ":" + code).getBytes(StandardCharsets.UTF_8));
    }

    DeviceVerificationProperties config() {
        return config;
    }

    private void send(Destination destination, String code, ClientContext client, String locale) {
        if ("EMAIL".equals(destination.channel())) {
            mailer.sendDeviceVerificationCode(destination.address(), code, config.codeTtl(), client, locale);
        } else {
            texts.sendDeviceVerificationCode(destination.address(), code, config.codeTtl(), locale);
        }
    }

    private Optional<Destination> destinationFor(AccountDirectory.Account account) {
        Optional<String> email = accounts.primaryEmailAddress(account.userId());
        if (email.isPresent()) {
            return Optional.of(new Destination("EMAIL", email.get(), RegistrationService.maskEmail(email.get())));
        }
        if (texts.available()) {
            Optional<PhoneNumber> phone = accounts.verifiedPhone(account.userId());
            if (phone.isPresent()) {
                return Optional.of(new Destination("SMS", phone.get().e164(), "•••" + phone.get().lastDigits(2)));
            }
        }
        return Optional.empty();
    }

    private Integer riskScore(UUID userId) {
        RiskScores source = risk.getIfAvailable();
        if (source == null) {
            return null;
        }
        Double value = source.riskOf(Set.of(userId)).get(userId);
        return value == null ? null : (int) Math.round(value * 100);
    }

    private static String truncate(String value, int max) {
        return value == null ? null : value.length() > max ? value.substring(0, max) : value;
    }

    private record Destination(String channel, String address, String hint) {
        @Override
        public String toString() {
            return "Destination[channel=%s, hint=%s]".formatted(channel, hint);
        }
    }
}
