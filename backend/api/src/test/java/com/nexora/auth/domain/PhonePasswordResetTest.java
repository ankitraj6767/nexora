package com.nexora.auth.domain;

import com.nexora.auth.api.SecurityEvents;
import com.nexora.auth.infrastructure.CredentialRepository;
import com.nexora.auth.infrastructure.PasswordResetRepository;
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
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Password recovery by phone — the recovery path of a phone-first account, which has no email to reset through.
 */
@DisplayName("password reset by phone")
class PhonePasswordResetTest {

    private static final String NUMBER = "+919876543210";
    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final ClientContext CLIENT =
            new ClientContext("android", "1.0", "device-1", "203.0.113.7", "ua", null);
    private static final UUID USER = Uuid7.generate();
    private static final AccountDirectory.Account ACCOUNT = new AccountDirectory.Account(
            USER, "phone.only", "Phone Only", NexoraPrincipal.AccountState.ACTIVE,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS, "hi-IN", "Asia/Kolkata", "IN", "IN", false, false);

    private final CredentialRepository credentials = Mockito.mock(CredentialRepository.class);
    private final PasswordResetRepository resets = Mockito.mock(PasswordResetRepository.class);
    private final com.nexora.auth.infrastructure.MfaChallengeRepository mfaChallenges = Mockito.mock(com.nexora.auth.infrastructure.MfaChallengeRepository.class);
    private final PasswordHasher hasher = Mockito.mock(PasswordHasher.class);
    private final PasswordPolicy policy = Mockito.mock(PasswordPolicy.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final TokenIssuer tokenIssuer = Mockito.mock(TokenIssuer.class);
    private final RateLimiter rateLimiter = Mockito.mock(RateLimiter.class);
    private final AuthMailer mailer = Mockito.mock(AuthMailer.class);
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
    private final BreachedPasswordCheck breach = Mockito.mock(BreachedPasswordCheck.class);
    private final OtpService otp = Mockito.mock(OtpService.class);
    private final AuthTexts texts = Mockito.mock(AuthTexts.class);
    private final SmsGate gate = new SmsGate(texts, new SmsProperties(List.of("+91"), null, null), rateLimiter);

    private final PasswordService passwords = new PasswordService(credentials, resets, hasher, policy, accounts,
            tokenIssuer, rateLimiter, mailer, events, breach, Clock.fixed(NOW, ZoneOffset.UTC), otp, gate, texts, mfaChallenges);

    PhonePasswordResetTest() {
        when(texts.available()).thenReturn(true);
        when(otp.issue(any(), any(), any(), anyString(), any())).thenReturn(
                new OtpService.IssuedCode(Uuid7.generate(), "654321", NOW.plusSeconds(600), Duration.ofMinutes(10)));
        when(hasher.hash(anyString())).thenReturn("hash");
        when(hasher.currentParams()).thenReturn("argon2id");
        when(breach.check(anyString())).thenReturn(BreachedPasswordCheck.Result.CHECKED);
        when(accounts.primaryEmailAddress(USER)).thenReturn(Optional.empty());
        when(accounts.lockStateForSecurityChange(USER)).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
    }

    @Test
    @DisplayName("texts a recovery code to a number on an account, in the account's locale")
    void textsAKnownNumber() {
        when(accounts.findByVerifiedPhone(new PhoneNumber(NUMBER))).thenReturn(Optional.of(ACCOUNT));

        passwords.requestPhoneReset(NUMBER, null, CLIENT);

        verify(otp).issue(eq(USER), eq(OtpChallengeEntity.Purpose.ACCOUNT_RECOVERY),
                eq(OtpChallengeEntity.Channel.SMS), eq(NUMBER), any());
        verify(texts).sendPasswordResetCode(NUMBER, "654321", Duration.ofMinutes(10), "hi-IN");
    }

    @Test
    @DisplayName("an unknown number does the same writes and texts nothing")
    void unknownNumberIsSilent() {
        when(accounts.findByVerifiedPhone(any())).thenReturn(Optional.empty());

        passwords.requestPhoneReset(NUMBER, "en", CLIENT);

        verify(otp).issue(isNull(), eq(OtpChallengeEntity.Purpose.ACCOUNT_RECOVERY), any(), eq(NUMBER), any());
        verify(texts, never()).sendPasswordResetCode(any(), any(), any(), any());
    }

    @Test
    @DisplayName("refuses a number outside the SMS allow-list")
    void refusesOutsideTheAllowList() {
        assertThatThrownBy(() -> passwords.requestPhoneReset("+14155550100", "en", CLIENT))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.CONTACT_NOT_ACCEPTED));
    }

    @Test
    @DisplayName("a redeemed code sets the password — creating the first credential of a passwordless account — "
            + "and ends every session")
    void resetsAndCreatesTheFirstCredential() {
        OtpChallengeEntity challenge = Mockito.mock(OtpChallengeEntity.class);
        when(challenge.getUserId()).thenReturn(USER);
        when(otp.verify(OtpChallengeEntity.Purpose.ACCOUNT_RECOVERY, NUMBER, "654321")).thenReturn(challenge);
        when(accounts.findByVerifiedPhone(new PhoneNumber(NUMBER))).thenReturn(Optional.of(ACCOUNT));
        when(credentials.findById(USER)).thenReturn(Optional.empty());
        when(tokenIssuer.revokeAllSessions(USER, null, "PASSWORD_RESET")).thenReturn(2);

        passwords.confirmPhoneReset(NUMBER, "654321", "a new long passphrase", CLIENT);

        verify(policy).validate("a new long passphrase", "phone.only", null);
        ArgumentCaptor<CredentialEntity> saved = ArgumentCaptor.forClass(CredentialEntity.class);
        verify(credentials).save(saved.capture());
        assertThat(saved.getValue().getUserId()).isEqualTo(USER);
        verify(resets).invalidateOutstanding(USER, NOW);
        verify(otp).invalidateAccountRecovery(USER, NOW);
        verify(mfaChallenges).supersedeForUser(USER, NOW);
        verify(tokenIssuer).revokeAllSessions(USER, null, "PASSWORD_RESET");
        verify(events).publish(any(SecurityEvents.AccountSecurityChanged.class));
    }

    @Test
    @DisplayName("a code for a number that has since moved to another account is OTP_INVALID")
    void numberMovedIsRefused() {
        OtpChallengeEntity challenge = Mockito.mock(OtpChallengeEntity.class);
        when(challenge.getUserId()).thenReturn(USER);
        when(otp.verify(any(), anyString(), anyString())).thenReturn(challenge);
        AccountDirectory.Account someoneElse = new AccountDirectory.Account(
                Uuid7.generate(), "other", "Other", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW", null, false, false);
        when(accounts.findByVerifiedPhone(any())).thenReturn(Optional.of(someoneElse));
        when(accounts.lockStateForSecurityChange(someoneElse.userId())).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));

        assertThatThrownBy(() -> passwords.confirmPhoneReset(NUMBER, "654321", "a new long passphrase", CLIENT))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.OTP_INVALID));
        verify(credentials, never()).save(any());
    }

    @Test
    @DisplayName("a challenge issued for an unknown number can never reset anything")
    void accountlessChallengeIsRefused() {
        OtpChallengeEntity challenge = Mockito.mock(OtpChallengeEntity.class);
        when(challenge.getUserId()).thenReturn(null);
        when(otp.verify(any(), anyString(), anyString())).thenReturn(challenge);

        assertThatThrownBy(() -> passwords.confirmPhoneReset(NUMBER, "654321", "a new long passphrase", CLIENT))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.OTP_INVALID));
    }
}
