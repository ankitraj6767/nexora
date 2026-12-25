package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.OAuthAuthorizationStore;
import com.nexora.auth.infrastructure.OAuthIdentityRepository;
import com.nexora.auth.infrastructure.OAuthSignupRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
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
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Signing in with Google or Apple, signing up with one, and connecting one to an existing account.
 *
 * <h2>Every round trip carries a nonce we issued, and spends it</h2>
 * The web flow asks {@link #authorize} for a provider URL; the nonce inside it is recorded (hashed) and the ID
 * token that comes back must carry it. The apps ask {@link #issueNonce} and hand it to the platform SDK. Either
 * way the nonce is single-use, so an ID token that leaks — from a log, a proxy, another app — cannot be replayed.
 *
 * <h2>Identity is the provider's subject, never the email</h2>
 * A known {@code (provider, sub)} signs in the account it is connected to. An unknown one never attaches itself to
 * an existing account by email, even a verified one: that would make "whoever controls a Google account with this
 * address" equivalent to the account owner, which is not a property we can check. The person is told to sign in the
 * usual way and connect the provider in Security settings ({@code OAUTH_LINK_REQUIRED}).
 *
 * <h2>A provider sign-in is a first factor, not a second</h2>
 * It continues through {@link LoginService#firstFactorPassed}, so an account with TOTP or a passkey is still asked
 * for it, and the session records {@code amr=[oauth, …]}.
 */
@Service
public class OAuthService {

    private static final Logger log = LoggerFactory.getLogger(OAuthService.class);

    static final Duration NONCE_TTL = Duration.ofMinutes(10);
    static final Duration SIGNUP_TTL = Duration.ofMinutes(15);

    private final OAuthProviders providers;
    private final OAuthProperties properties;
    private final OAuthAuthorizationStore authorizations;
    private final OAuthIdentityRepository identities;
    private final OAuthSignupRepository signups;
    private final AccountDirectory accounts;
    private final LoginService login;
    private final OwnerConfirmation owner;
    private final AuthMailer mailer;
    private final RateLimiter rateLimiter;
    /** The signup meter and invite attribution shared with email and phone registration. */
    private final SignupRules signup;
    private final DomainEventPublisher events;
    private final Clock clock;

    public OAuthService(OAuthProviders providers, OAuthProperties properties, OAuthAuthorizationStore authorizations,
                        OAuthIdentityRepository identities, OAuthSignupRepository signups, AccountDirectory accounts,
                        LoginService login, OwnerConfirmation owner, AuthMailer mailer, RateLimiter rateLimiter,
                        DomainEventPublisher events, Clock clock, SignupRules signup) {
        this.signup = signup;
        this.providers = providers;
        this.properties = properties;
        this.authorizations = authorizations;
        this.identities = identities;
        this.signups = signups;
        this.accounts = accounts;
        this.login = login;
        this.owner = owner;
        this.mailer = mailer;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ types

    public record Authorization(String authorizationUrl, String nonce, Instant expiresAt) {
        @Override
        public String toString() {
            return "Authorization[expiresAt=%s]".formatted(expiresAt);
        }
    }

    /** What a provider sign-in led to. */
    public sealed interface Outcome {
        record SignedIn(LoginOutcome login) implements Outcome {
        }

        /**
         * The provider account is new to us. The client collects a handle and birth date and calls
         * {@link #completeSignup} with the ticket.
         */
        record SignupRequired(String ticket, String email, String suggestedName, Instant expiresAt)
                implements Outcome {
            @Override
            public String toString() {
                return "SignupRequired[expiresAt=%s]".formatted(expiresAt);
            }
        }
    }

    /** @param inviteToken from an invite link, may be null; never logged */
    public record SignupCommand(String handle, String displayName, LocalDate birthDate, String countryCode,
                                String locale, String timezone, String inviteToken) {
        @Override
        public String toString() {
            return "SignupCommand[handle=%s, country=%s]".formatted(handle, countryCode);
        }
    }

    public record Connected(OAuthProvider provider, String email, Instant linkedAt) {
    }

    /**
     * @param providers   what this deployment offers, for the Security screen
     * @param connected   what this account has connected
     * @param confirmWith {@code password} or {@code step-up}, what connecting or disconnecting will ask for
     * @param hasPassword whether disconnecting the last provider would leave a way to sign in
     */
    public record Status(List<OAuthProvider> providers, List<Connected> connected, String confirmWith,
                         boolean hasPassword) {
    }

    // ------------------------------------------------------------------ nonces

    /** A provider URL for the web flow, with a fresh single-use nonce inside it. */
    @Transactional
    public Authorization authorize(OAuthProvider provider, String redirectUri, String state, String codeChallenge) {
        requireRedirect(provider, redirectUri);
        String nonce = newNonce(provider, OAuthAuthorizationStore.Purpose.SIGN_IN, null);
        return new Authorization(providers.authorizationUrl(provider, redirectUri, state, nonce, codeChallenge),
                nonce, clock.instant().plus(NONCE_TTL));
    }

    /**
     * The same, for connecting a provider to the signed-in account. The owner is confirmed <em>here</em>, before
     * the redirect, because nothing can be asked for once the browser is at Google; the nonce is then bound to this
     * account so the code that comes back can only be redeemed into it.
     */
    @Transactional
    public Authorization authorizeLink(NexoraPrincipal actor, OAuthProvider provider, String redirectUri,
                                       String state, String codeChallenge, String currentPassword) {
        requireRedirect(provider, redirectUri);
        owner.confirm(actor, currentPassword, clock.instant());
        String nonce = newNonce(provider, OAuthAuthorizationStore.Purpose.LINK, actor.userId());
        return new Authorization(providers.authorizationUrl(provider, redirectUri, state, nonce, codeChallenge),
                nonce, clock.instant().plus(NONCE_TTL));
    }

    /** A nonce for the apps, which hand it to the platform SDK and send the resulting ID token back. */
    @Transactional
    public Authorization issueNonce(OAuthProvider provider) {
        requireConfigured(provider);
        String nonce = newNonce(provider, OAuthAuthorizationStore.Purpose.SIGN_IN, null);
        return new Authorization(null, nonce, clock.instant().plus(NONCE_TTL));
    }

    /** A link nonce for the apps, after the same owner confirmation as {@link #authorizeLink}. */
    @Transactional
    public Authorization issueLinkNonce(NexoraPrincipal actor, OAuthProvider provider, String currentPassword) {
        requireConfigured(provider);
        owner.confirm(actor, currentPassword, clock.instant());
        String nonce = newNonce(provider, OAuthAuthorizationStore.Purpose.LINK, actor.userId());
        return new Authorization(null, nonce, clock.instant().plus(NONCE_TTL));
    }

    private String newNonce(OAuthProvider provider, OAuthAuthorizationStore.Purpose purpose, UUID userId) {
        requireConfigured(provider);
        String nonce = Hashing.randomToken();
        Instant now = clock.instant();
        authorizations.create(Hashing.sha256(nonce), provider, purpose, userId, now, now.plus(NONCE_TTL));
        return nonce;
    }

    // ------------------------------------------------------------------ sign in

    /** The web flow's return leg: exchange the code, then continue as {@link #signInWithIdToken}. */
    @Transactional
    public Outcome signInWithCode(OAuthProvider provider, String code, String codeVerifier, String redirectUri,
                                  String nonce, String nameHint, ClientContext client) {
        requireRedirect(provider, redirectUri);
        meterSignIn(client);
        String idToken = providers.exchangeCode(provider, code, redirectUri, codeVerifier);
        return signIn(provider, idToken, nonce, nameHint, client);
    }

    /** The apps' flow: the platform SDK already produced an ID token over our nonce. */
    @Transactional
    public Outcome signInWithIdToken(OAuthProvider provider, String idToken, String nonce, String nameHint,
                                     ClientContext client) {
        meterSignIn(client);
        return signIn(provider, idToken, nonce, nameHint, client);
    }

    private Outcome signIn(OAuthProvider provider, String idToken, String nonce, String nameHint,
                           ClientContext client) {
        OAuthProviders.VerifiedIdentity identity = verifiedWithNonce(provider, idToken, nonce,
                OAuthAuthorizationStore.Purpose.SIGN_IN).identity();

        Optional<OAuthIdentityEntity> connected =
                identities.findByProviderAndSubject(provider.name(), identity.subject());
        if (connected.isPresent()) {
            OAuthIdentityEntity row = connected.get();
            AccountDirectory.Account account = accounts.findById(row.getUserId())
                    .orElseThrow(() -> new NexoraException(ErrorCode.OAUTH_FAILED));
            if (!account.state().canAuthenticate()) {
                throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
            }
            if (login.lockedOut(account.userId())) {
                throw NexoraException.rateLimited(LoginService.LOCKOUT_DURATION.toSeconds());
            }
            row.refreshEmail(identity.email());
            identities.save(row);
            log.info("{} sign-in for account {}", provider, account.userId());
            return new Outcome.SignedIn(login.firstFactorPassed(account, "oauth", client));
        }

        if (identity.email() == null || !identity.emailVerified()) {
            // Email is the account's recovery channel and is mandatory; without a verified one we cannot create an
            // account that its owner could ever recover.
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED,
                    provider.displayName() + " didn't share a verified email, so we can't create an account "
                            + "from it. Sign up with your email instead.");
        }
        if (accounts.isEmailTakenByVerifiedAccount(identity.email())) {
            log.info("{} sign-in with an unconnected identity whose email belongs to an account; link required",
                    provider);
            throw new NexoraException(ErrorCode.OAUTH_LINK_REQUIRED);
        }

        String ticket = Hashing.randomToken();
        Instant now = clock.instant();
        String name = firstPresent(identity.name(), nameHint);
        signups.save(new OAuthSignupEntity(Uuid7.generate(), Hashing.sha256(ticket), provider, identity.subject(),
                identity.email(), name == null ? null : truncate(name, 50), now, now.plus(SIGNUP_TTL)));
        return new Outcome.SignupRequired(ticket, identity.email(), name, now.plus(SIGNUP_TTL));
    }

    /**
     * Creates the account for a new provider identity, with its email already verified (the provider verified it),
     * connects the identity, and signs in.
     */
    @Transactional
    public LoginOutcome completeSignup(String ticket, SignupCommand command, ClientContext client) {
        Instant now = clock.instant();
        signup.meter(client);

        OAuthSignupEntity pending = signups.findByTicketHash(Hashing.sha256(ticket == null ? "" : ticket))
                .filter(row -> row.isOpen(now))
                .orElseThrow(() -> new NexoraException(ErrorCode.OAUTH_FAILED,
                        "That sign-up has expired. Start again."));
        pending.consume(now);
        signups.save(pending);

        if (identities.findByProviderAndSubject(pending.getProvider().name(), pending.getSubject()).isPresent()) {
            throw new NexoraException(ErrorCode.OAUTH_FAILED);
        }

        AccountDirectory.ProvisionResult provisioned = accounts.provision(new AccountDirectory.ProvisionCommand(
                command.handle(),
                command.displayName(),
                pending.getEmail(),
                command.birthDate(),
                "ROW",
                command.countryCode(),
                command.locale(),
                command.timezone(),
                client.ipAddress(),
                client.deviceIdHash(),
                null));
        if (!provisioned.wasCreated()) {
            throw new NexoraException(ErrorCode.OAUTH_LINK_REQUIRED);
        }
        accounts.completeEmailVerification(provisioned.userId(), pending.getEmail());
        identities.save(new OAuthIdentityEntity(Uuid7.generate(), provisioned.userId(), pending.getProvider(),
                pending.getSubject(), pending.getEmail(), now));
        // The provider verified the email, so there is no later verification step to complete the invite at: it is
        // attributed and completed here, inside the same transaction as the account.
        signup.recordAndCompleteInvite(command.inviteToken(), provisioned.userId());

        AccountDirectory.Account account = accounts.findById(provisioned.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.INTERNAL_ERROR));
        log.info("Account {} created with {}", account.userId(), pending.getProvider());
        return login.firstFactorPassed(account, "oauth", client);
    }

    // ------------------------------------------------------------------ connect / disconnect

    @Transactional(readOnly = true)
    public Status status(NexoraPrincipal actor) {
        List<Connected> connected = identities.findByUserId(actor.userId()).stream()
                .map(row -> new Connected(row.getProvider(), row.getEmail(), row.getLinkedAt()))
                .toList();
        return new Status(providers.configuredProviders(), connected, owner.method(actor.userId()),
                owner.hasPassword(actor.userId()));
    }

    /** Connects the provider account behind a code or ID token obtained with a LINK nonce. */
    @Transactional
    public Connected link(NexoraPrincipal actor, OAuthProvider provider, String code, String codeVerifier,
                          String redirectUri, String idToken, String nonce) {
        String token;
        if (code != null && !code.isBlank()) {
            requireRedirect(provider, redirectUri);
            token = providers.exchangeCode(provider, code, redirectUri, codeVerifier);
        } else if (idToken != null && !idToken.isBlank()) {
            token = idToken;
        } else {
            throw NexoraException.validation("code", "REQUIRED", "Nothing to connect.");
        }
        Verified verified = verifiedWithNonce(provider, token, nonce, OAuthAuthorizationStore.Purpose.LINK);
        if (verified.boundTo() == null || !verified.boundTo().equals(actor.userId())) {
            log.warn("{} link for account {} presented a nonce bound to another account", provider, actor.userId());
            throw new NexoraException(ErrorCode.OAUTH_FAILED);
        }
        OAuthProviders.VerifiedIdentity identity = verified.identity();

        // The provider round-trip is finished. Serialize local sign-in-method changes with password/contact
        // lifecycle writes, but never hold this row lock during external provider verification.
        requireSecurityChangeLock(actor.userId());
        Optional<OAuthIdentityEntity> existing =
                identities.findByProviderAndSubject(provider.name(), identity.subject());
        if (existing.isPresent()) {
            if (existing.get().getUserId().equals(actor.userId())) {
                OAuthIdentityEntity row = existing.get();
                return new Connected(provider, row.getEmail(), row.getLinkedAt());
            }
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED,
                    "That " + provider.displayName() + " account is already connected to a different account.");
        }
        if (identities.findByUserId(actor.userId()).stream().anyMatch(row -> row.getProvider() == provider)) {
            throw new NexoraException(ErrorCode.CONFLICT,
                    "A different " + provider.displayName() + " account is already connected. Disconnect it first.");
        }

        // PostgreSQL persists microseconds; return precisely the version later read by the status endpoint.
        Instant now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.MICROS);
        OAuthIdentityEntity row = identities.save(new OAuthIdentityEntity(Uuid7.generate(), actor.userId(), provider,
                identity.subject(), identity.email(), now));
        announce(actor, provider, true, now);
        log.info("{} connected to account {}", provider, actor.userId());
        return new Connected(provider, row.getEmail(), row.getLinkedAt());
    }

    /**
     * Disconnects a provider. Refused when it would leave the account with no way to sign in: no password and no
     * other connected provider.
     */
    @Transactional
    public void unlink(NexoraPrincipal actor, OAuthProvider provider, String currentPassword) {
        unlink(actor, provider, currentPassword, null);
    }

    /** Optional version from the owner's connected-account status makes a stale unlink a definite conflict. */
    @Transactional
    public void unlink(NexoraPrincipal actor, OAuthProvider provider, String currentPassword, Instant expectedLinkedAt) {
        requireSecurityChangeLock(actor.userId());
        Instant now = clock.instant();
        List<OAuthIdentityEntity> rows = identities.findByUserId(actor.userId());
        OAuthIdentityEntity row = rows.stream().filter(candidate -> candidate.getProvider() == provider)
                .findFirst().orElseThrow(() -> expectedLinkedAt == null
                        ? NexoraException.notFound(ErrorCode.NOT_FOUND) : connectedChanged());
        if (expectedLinkedAt != null && !expectedLinkedAt.equals(row.getLinkedAt())) {
            throw connectedChanged();
        }
        if (!owner.hasPassword(actor.userId()) && rows.size() == 1) {
            throw new NexoraException(ErrorCode.CONFLICT, "This is the only way you sign in. Set a password first "
                    + "(use “Forgot password” on the sign-in page), then disconnect " + provider.displayName() + ".");
        }
        owner.confirm(actor, currentPassword, now);
        identities.delete(row);
        announce(actor, provider, false, now);
        log.info("{} disconnected from account {}", provider, actor.userId());
    }

    private void requireSecurityChangeLock(UUID userId) {
        if (accounts.lockStateForSecurityChange(userId)
                .filter(NexoraPrincipal.AccountState::canWrite).isEmpty()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
    }

    private static NexoraException connectedChanged() {
        return new NexoraException(ErrorCode.CONFLICT,
                "This connected account changed. Refresh your security settings before disconnecting it.");
    }

    private void announce(NexoraPrincipal actor, OAuthProvider provider, boolean connected, Instant now) {
        accounts.primaryEmailAddress(actor.userId()).ifPresent(address ->
                mailer.sendConnectedAccountAlert(address, connected, provider.displayName(), actor.locale()));
        events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                actor.userId(), com.nexora.auth.api.SecurityEvents.Kind.CONNECTED_ACCOUNT_CHANGED, now));
    }

    // ------------------------------------------------------------------ internals

    private record Verified(OAuthProviders.VerifiedIdentity identity, UUID boundTo) {
    }

    /**
     * Verifies the token, then spends the nonce it must carry. The spend commits on its own
     * ({@link OAuthAuthorizationStore#consume}), so a request that fails afterwards cannot hand the nonce back.
     */
    private Verified verifiedWithNonce(OAuthProvider provider, String idToken, String nonce,
                                       OAuthAuthorizationStore.Purpose purpose) {
        OAuthProviders.VerifiedIdentity identity = providers.verify(provider, idToken);
        if (nonce == null || nonce.isBlank() || identity.nonce() == null || !nonceMatches(provider, identity.nonce(),
                nonce)) {
            log.info("{} ID token rejected: nonce mismatch", provider);
            throw new NexoraException(ErrorCode.OAUTH_FAILED);
        }
        Optional<Optional<UUID>> spent = authorizations.consume(Hashing.sha256(nonce), provider, purpose,
                clock.instant());
        if (spent.isEmpty()) {
            log.info("{} ID token rejected: nonce not open", provider);
            throw new NexoraException(ErrorCode.OAUTH_FAILED);
        }
        return new Verified(identity, spent.get().orElse(null));
    }

    /**
     * The token's nonce is ours verbatim, or — for Apple's native flow, where the app passes {@code sha256(nonce)}
     * to the SDK as Apple recommends — the hex digest of it. Both still require knowing a nonce we issued.
     */
    static boolean nonceMatches(OAuthProvider provider, String inToken, String presented) {
        if (Hashing.constantTimeEquals(inToken.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                presented.getBytes(java.nio.charset.StandardCharsets.UTF_8))) {
            return true;
        }
        if (provider == OAuthProvider.APPLE) {
            String digest = Hashing.toHex(Hashing.sha256(presented));
            return Hashing.constantTimeEquals(inToken.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                    digest.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
        return false;
    }

    private void requireConfigured(OAuthProvider provider) {
        if (!providers.configured(provider)) {
            throw new NexoraException(ErrorCode.NOT_IMPLEMENTED,
                    provider.displayName() + " sign-in isn't available here.");
        }
    }

    /** The redirect must be exactly {@code <allowed origin>/oauth/<provider>/callback}. */
    private void requireRedirect(OAuthProvider provider, String redirectUri) {
        requireConfigured(provider);
        String suffix = "/oauth/" + provider.slug() + "/callback";
        boolean allowed = redirectUri != null && properties.redirectOrigins().stream()
                .anyMatch(origin -> redirectUri.equals(origin.replaceAll("/+$", "") + suffix));
        if (!allowed) {
            throw NexoraException.validation("redirectUri", "NOT_ALLOWED", "That return address isn't allowed.");
        }
    }

    private void meterSignIn(ClientContext client) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.LOGIN_PER_IP, RateLimiter.ipKey(client.ipAddress()));
    }

    private static String firstPresent(String a, String b) {
        if (a != null && !a.isBlank()) {
            return a.strip();
        }
        return b == null || b.isBlank() ? null : b.strip();
    }

    private static String truncate(String value, int max) {
        return value.length() <= max ? value : value.substring(0, max);
    }
}
