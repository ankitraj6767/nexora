package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.CredentialRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * Proves the person holding a session is the account's owner, for changes that add or remove a way to sign in
 * (a phone number, a connected Google or Apple account).
 *
 * <p>A step-up when the account has a second factor — a password alone is the one thing an attacker with a
 * session is most likely to also have — and the current password when it does not. A step-up-only rule would make
 * these features unreachable for the many accounts with no second factor to step up with.
 */
@Component
public class OwnerConfirmation {

    static final Duration STEP_UP_WINDOW = Duration.ofMinutes(15);

    private final LoginService login;
    private final CredentialRepository credentials;
    private final PasswordHasher passwordHasher;
    private final RateLimiter rateLimiter;

    public OwnerConfirmation(LoginService login, CredentialRepository credentials, PasswordHasher passwordHasher,
                             RateLimiter rateLimiter) {
        this.login = login;
        this.credentials = credentials;
        this.passwordHasher = passwordHasher;
        this.rateLimiter = rateLimiter;
    }

    /** {@code step-up} or {@code password}: what {@link #confirm} will ask this account for. */
    public String method(UUID userId) {
        return login.hasSecondFactor(userId) ? "step-up" : "password";
    }

    /**
     * @throws NexoraException {@code STEP_UP_REQUIRED}, or {@code VALIDATION_FAILED} on {@code currentPassword}
     */
    public void confirm(NexoraPrincipal actor, String currentPassword, Instant now) {
        if (login.hasSecondFactor(actor.userId())) {
            if (!actor.steppedUpWithin(STEP_UP_WINDOW, now)) {
                throw new NexoraException(ErrorCode.STEP_UP_REQUIRED);
            }
            return;
        }
        // Metered before the Argon2 verify, which is the expensive part.
        rateLimiter.consumeOrThrow(RateLimitPolicy.PASSWORD_CONFIRM, RateLimiter.userKey(actor.userId()));
        boolean matches = currentPassword != null && !currentPassword.isEmpty()
                && credentials.findById(actor.userId())
                        .map(credential -> passwordHasher.matches(currentPassword, credential.getPasswordHash()))
                        .orElse(false);
        if (!matches) {
            // 400 on the field rather than 401: the session is fine, and a 401 would send the client to refresh it.
            throw NexoraException.validation("currentPassword", "INCORRECT", "That password isn't right.");
        }
    }

    /** Whether the account has a password it could sign in with. */
    public boolean hasPassword(UUID userId) {
        return credentials.existsById(userId);
    }
}
