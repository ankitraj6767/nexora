package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.CredentialRepository;
import com.nexora.auth.infrastructure.OAuthAuthorizationStore;
import com.nexora.auth.infrastructure.OAuthIdentityRepository;
import com.nexora.auth.infrastructure.OAuthSignupRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.Invites;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Invite attribution on the sign-up paths whose contact is verified as the account is created: OAuth (the provider
 * verified the email) and phone-first (the texted code proved the number). Both complete the invite immediately;
 * email registration only records it, and completes it at email verification.
 */
@DisplayName("invite attribution at sign-up")
class SignupInviteAttributionTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final ClientContext CLIENT =
            new ClientContext("web", "1.0", "device-1", "203.0.113.7", "ua", null);

    private final Invites invites = Mockito.mock(Invites.class);
    private final SignupRules rules = new SignupRules(Mockito.mock(RateLimiter.class), Mockito.mock(PasswordPolicy.class),
            Mockito.mock(BreachedPasswordCheck.class), Mockito.mock(CredentialRepository.class),
            Mockito.mock(PasswordHasher.class), invites, Clock.fixed(NOW, ZoneOffset.UTC));

    @Nested
    @DisplayName("SignupRules")
    class Rules {

        @Test
        @DisplayName("recordAndCompleteInvite records, then completes, for a token")
        void recordsThenCompletes() {
            UUID user = Uuid7.generate();
            rules.recordAndCompleteInvite("tok_123", user);
            InOrder order = inOrder(invites);
            order.verify(invites).recordRegistration("tok_123", user);
            order.verify(invites).completeRegistration(user);
        }

        @Test
        @DisplayName("no token, or a blank one, touches nothing")
        void noTokenIsANoOp() {
            rules.recordAndCompleteInvite(null, Uuid7.generate());
            rules.recordAndCompleteInvite("  ", Uuid7.generate());
            rules.recordInvite(null, Uuid7.generate());
            verifyNoInteractions(invites);
        }

        @Test
        @DisplayName("recordInvite only records: completion waits for email verification")
        void recordOnly() {
            UUID user = Uuid7.generate();
            rules.recordInvite("tok_123", user);
            verify(invites).recordRegistration("tok_123", user);
            verify(invites, never()).completeRegistration(any());
        }
    }

    @Nested
    @DisplayName("OAuth sign-up")
    class OAuth {

        private final OAuthSignupRepository signups = Mockito.mock(OAuthSignupRepository.class);
        private final OAuthIdentityRepository identities = Mockito.mock(OAuthIdentityRepository.class);
        private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
        private final LoginService login = Mockito.mock(LoginService.class);
        private final SignupRules signup = Mockito.mock(SignupRules.class);
        private final OAuthService oauth = new OAuthService(Mockito.mock(OAuthProviders.class),
                Mockito.mock(OAuthProperties.class), Mockito.mock(OAuthAuthorizationStore.class), identities, signups,
                accounts, login, Mockito.mock(OwnerConfirmation.class), Mockito.mock(AuthMailer.class),
                Mockito.mock(RateLimiter.class), Mockito.mock(DomainEventPublisher.class),
                Clock.fixed(NOW, ZoneOffset.UTC), signup);

        @Test
        @DisplayName("creates the account, verifies its email, then records and completes the invite")
        void completesTheInvite() {
            String ticket = "ticket-1";
            when(signups.findByTicketHash(any())).thenReturn(Optional.of(new OAuthSignupEntity(Uuid7.generate(),
                    Hashing.sha256(ticket), OAuthProvider.GOOGLE, "sub-1", "person@example.com", "Person", NOW,
                    NOW.plusSeconds(900))));
            when(identities.findByProviderAndSubject(anyString(), anyString())).thenReturn(Optional.empty());
            UUID user = Uuid7.generate();
            when(accounts.provision(any())).thenReturn(AccountDirectory.ProvisionResult.created(user, Uuid7.generate(),
                    "person"));
            when(accounts.findById(user)).thenReturn(Optional.of(new AccountDirectory.Account(user, "person", "Person",
                    NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW",
                    null, false, false)));

            oauth.completeSignup(ticket, new OAuthService.SignupCommand("person", "Person", LocalDate.of(1990, 1, 1),
                    "IN", "en", "UTC", "tok_abc"), CLIENT);

            InOrder order = inOrder(signup, accounts);
            order.verify(signup).meter(CLIENT);
            order.verify(accounts).provision(any());
            order.verify(accounts).completeEmailVerification(user, "person@example.com");
            order.verify(signup).recordAndCompleteInvite("tok_abc", user);
        }
    }
}
