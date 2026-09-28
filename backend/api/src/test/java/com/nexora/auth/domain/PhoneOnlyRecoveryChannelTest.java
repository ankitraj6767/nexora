package com.nexora.auth.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.PhoneNumber;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.outbound.SmsProperties;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** A phone-first account's number is its recovery channel, so it can be replaced but not removed. */
@DisplayName("phone-only account: the number cannot be removed")
class PhoneOnlyRecoveryChannelTest {

    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final AuthTexts texts = Mockito.mock(AuthTexts.class);
    private final RateLimiter rateLimiter = Mockito.mock(RateLimiter.class);
    private final SmsProperties sms = new SmsProperties(List.of("+91"), null, null);
    private final PhoneService phones = new PhoneService(Mockito.mock(OtpService.class), accounts, texts,
            Mockito.mock(AuthMailer.class), Mockito.mock(SessionService.class), Mockito.mock(LoginService.class),
            Mockito.mock(OwnerConfirmation.class), rateLimiter, sms, Mockito.mock(DomainEventPublisher.class),
            Clock.systemUTC(), new SmsGate(texts, sms, rateLimiter));

    private final UUID user = Uuid7.generate();
    private final NexoraPrincipal actor = new NexoraPrincipal(user, Uuid7.generate(), Set.of(), Set.of(),
            NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
            Set.of("sms"), null, null, "en", "IN");

    @Test
    @DisplayName("refused with CONFLICT when the account has no email, and nothing is removed")
    void refusedWithoutEmail() {
        when(accounts.primaryEmailAddress(user)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> phones.removeNumber(actor, "pw"))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
        verify(accounts, never()).removePhone(any());
    }

    @Test
    @DisplayName("still allowed for an account with an email to recover through")
    void allowedWithEmail() {
        when(accounts.primaryEmailAddress(user)).thenReturn(Optional.of("person@example.com"));
        when(accounts.removePhone(user)).thenReturn(Optional.of(new PhoneNumber("+919876543210")));

        phones.removeNumber(actor, "pw");

        verify(accounts).removePhone(user);
    }
}
