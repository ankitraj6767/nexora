package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.CredentialRepository;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.socialgraph.api.Invites;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The checks and writes every way of creating an account shares: email registration, phone-first registration and
 * OAuth sign-up.
 *
 * <p>Extracted so the three paths cannot drift. The admission rules that decide whether an account may exist at all
 * — handle, age, country and region, signup clustering — live in {@code identity}'s provisioning and are shared there;
 * this class holds the ones that belong to {@code auth}: the signup meter, the password policy and breach check, the
 * credential write, and invite attribution.
 *
 * <p>Deliberately not transactional and holds no state: every method runs inside the caller's transaction, so a
 * refusal anywhere rolls the whole sign-up back.
 */
@Component
public class SignupRules {

    private final RateLimiter rateLimiter;
    private final PasswordPolicy passwordPolicy;
    private final BreachedPasswordCheck breachCheck;
    private final CredentialRepository credentials;
    private final PasswordHasher passwordHasher;
    private final Invites invites;
    private final Clock clock;

    public SignupRules(RateLimiter rateLimiter,
                       PasswordPolicy passwordPolicy,
                       BreachedPasswordCheck breachCheck,
                       CredentialRepository credentials,
                       PasswordHasher passwordHasher,
                       Invites invites,
                       Clock clock) {
        this.rateLimiter = rateLimiter;
        this.passwordPolicy = passwordPolicy;
        this.breachCheck = breachCheck;
        this.credentials = credentials;
        this.passwordHasher = passwordHasher;
        this.invites = invites;
        this.clock = clock;
    }

    /**
     * The account-creation meter: per IP and per /24. Fails CLOSED — signup is the entry point for bulk account
     * creation, and being briefly unavailable is far better than an unmetered registration burst (adr/0003).
     */
    public void meter(ClientContext client) {
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.SIGNUP_PER_IP,
                        RateLimiter.ipKey(client.ipAddress())),
                RateLimiter.Bucket.of(RateLimitPolicy.SIGNUP_PER_SUBNET,
                        RateLimiter.subnetKey(client.ipAddress()))));
    }

    /**
     * The password policy, then the breach check. Run before any contact is looked at, so a weak or breached
     * password is refused identically whether or not the contact is already registered.
     *
     * @param email the contact address when there is one, for the "don't reuse your address" rule; null otherwise
     */
    public BreachedPasswordCheck.Result checkPassword(String password, String handle, String email) {
        passwordPolicy.validate(password, handle, email);
        return breachCheck.check(password);
    }

    /** Stores the new account's password credential. */
    public void storeCredential(UUID userId, String password, BreachedPasswordCheck.Result breach) {
        Instant now = clock.instant();
        CredentialEntity credential = new CredentialEntity(
                userId,
                passwordHasher.hash(password),
                passwordHasher.currentParams(),
                now);
        if (breach == BreachedPasswordCheck.Result.CHECKED) {
            credential.markBreachChecked(now);
        }
        credentials.save(credential);
    }

    /**
     * Attributes an unverified account to an invite link. Pending until the contact is verified; an unknown or dead
     * token is ignored, never refused.
     */
    public void recordInvite(String inviteToken, UUID userId) {
        if (inviteToken != null && !inviteToken.isBlank()) {
            invites.recordRegistration(inviteToken, userId);
        }
    }

    /**
     * Attributes <em>and completes</em> an invite for an account whose contact was verified as it was created — a
     * phone proven by a texted code, or an email a provider verified. There is no later verification step to wait for,
     * so the follow of the inviter happens now. A no-op without a token.
     */
    public void recordAndCompleteInvite(String inviteToken, UUID userId) {
        if (inviteToken != null && !inviteToken.isBlank()) {
            invites.recordRegistration(inviteToken, userId);
            invites.completeRegistration(userId);
        }
    }
}
