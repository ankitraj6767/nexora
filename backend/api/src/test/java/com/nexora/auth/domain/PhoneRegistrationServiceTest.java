package com.nexora.auth.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.PhoneNumber;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.outbound.SmsProperties;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.security.api.LoginEventRecorder;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mockito;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Phone-first registration, against mocks of everything it composes.
 *
 * <p>What this cannot check: the identity-side admission rules and the OTP store themselves, which are exercised where
 * they live. It checks that this flow routes through them — the same {@link SignupRules}, the same provisioning path —
 * and the anti-enumeration contract of {@code start}.
 */
@DisplayName("phone-first registration")
class PhoneRegistrationServiceTest {

    private static final String NUMBER = "+919876543210";
    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final ClientContext CLIENT =
            new ClientContext("ios", "1.0", "device-1", "203.0.113.7", "ua", null);

    private final AuthTexts texts = Mockito.mock(AuthTexts.class);
    private final RateLimiter rateLimiter = Mockito.mock(RateLimiter.class);
    private final SmsProperties sms = new SmsProperties(List.of("+91"), null, null);
    private final SmsGate gate = new SmsGate(texts, sms, rateLimiter);
    private final OtpService otp = Mockito.mock(OtpService.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final SignupRules signup = Mockito.mock(SignupRules.class);
    private final TokenIssuer tokenIssuer = Mockito.mock(TokenIssuer.class);
    private final LoginEventRecorder loginEvents = Mockito.mock(LoginEventRecorder.class);

    private final PhoneRegistrationService service = new PhoneRegistrationService(
            gate, texts, otp, accounts, signup, tokenIssuer, loginEvents);

    PhoneRegistrationServiceTest() {
        when(texts.available()).thenReturn(true);
        when(otp.issue(any(), any(), any(), anyString(), any())).thenReturn(
                new OtpService.IssuedCode(Uuid7.generate(), "123456", NOW.plusSeconds(600), Duration.ofMinutes(10)));
    }

    @Nested
    @DisplayName("start")
    class Start {

        @Test
        @DisplayName("texts a registration code to a free number, under a challenge that names no account")
        void textsAFreeNumber() {
            when(accounts.isPhoneTakenByVerifiedAccount(new PhoneNumber(NUMBER))).thenReturn(false);

            RegistrationService.RegistrationResult result = service.start("+91 98765 43210", "en-IN", CLIENT);

            verify(otp).issue(isNull(), eq(OtpChallengeEntity.Purpose.PHONE_REGISTRATION),
                    eq(OtpChallengeEntity.Channel.SMS), eq(NUMBER), eq(PhoneRegistrationService.CODE_TTL));
            verify(texts).sendRegistrationCode(NUMBER, "123456", Duration.ofMinutes(10), "en-IN");
            assertThat(result.channel()).isEqualTo("SMS");
            assertThat(result.destinationHint()).doesNotContain("98765");
        }

        @Test
        @DisplayName("answers a taken number identically, does the same writes, and texts nothing")
        void takenNumberIsUniform() {
            when(accounts.isPhoneTakenByVerifiedAccount(new PhoneNumber(NUMBER))).thenReturn(false);
            RegistrationService.RegistrationResult free = service.start(NUMBER, "en-IN", CLIENT);

            Mockito.clearInvocations(texts, otp);
            when(accounts.isPhoneTakenByVerifiedAccount(new PhoneNumber(NUMBER))).thenReturn(true);
            RegistrationService.RegistrationResult taken = service.start(NUMBER, "en-IN", CLIENT);

            assertThat(taken).isEqualTo(free);
            verify(otp).issue(isNull(), eq(OtpChallengeEntity.Purpose.PHONE_REGISTRATION), any(), eq(NUMBER), any());
            verify(texts, never()).sendRegistrationCode(anyString(), anyString(), any(), any());
        }

        @Test
        @DisplayName("refuses a number outside the SMS prefix allow-list before metering or writing anything")
        void refusesOutsideTheAllowList() {
            assertThatThrownBy(() -> service.start("+14155550100", "en", CLIENT))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.CONTACT_NOT_ACCEPTED));
            verifyNoInteractions(rateLimiter, otp);
        }

        @Test
        @DisplayName("meters every send per number and per IP")
        void metersTheSend() {
            service.start(NUMBER, "en", CLIENT);
            @SuppressWarnings("unchecked")
            ArgumentCaptor<List<RateLimiter.Bucket>> buckets = ArgumentCaptor.forClass(List.class);
            verify(rateLimiter).consumeAllOrThrow(buckets.capture());
            assertThat(buckets.getValue()).hasSize(2);
        }

        @Test
        @DisplayName("is NOT_IMPLEMENTED with no SMS provider")
        void needsAProvider() {
            when(texts.available()).thenReturn(false);
            assertThatThrownBy(() -> service.start(NUMBER, "en", CLIENT))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_IMPLEMENTED));
        }
    }

    @Nested
    @DisplayName("verify")
    class Verify {

        private final UUID userId = Uuid7.generate();
        private final IssuedSession session = new IssuedSession(Uuid7.generate(), "access", NOW.plusSeconds(900),
                900, "refresh", NOW.plusSeconds(86_400));

        private PhoneRegistrationService.VerifyCommand command(String password, String invite) {
            return new PhoneRegistrationService.VerifyCommand(NUMBER, "123456", "new.user", "New User", password,
                    LocalDate.of(2000, 1, 1), "ROW", "IN", "en-IN", "Asia/Kolkata", "fp", invite);
        }

        private void provisions() {
            when(accounts.provisionWithVerifiedPhone(any(), eq(new PhoneNumber(NUMBER))))
                    .thenReturn(AccountDirectory.ProvisionResult.created(userId, null, "new.user"));
            when(tokenIssuer.openSession(eq(userId), any(), any())).thenReturn(session);
        }

        @Test
        @DisplayName("redeems the code, then creates the account through the shared rules, then signs in")
        void createsAndSignsIn() {
            provisions();
            when(signup.checkPassword("correct horse battery", "new.user", null))
                    .thenReturn(BreachedPasswordCheck.Result.CHECKED);

            IssuedSession issued = service.verify(command("correct horse battery", "invite-token"), CLIENT);

            assertThat(issued).isSameAs(session);
            InOrder order = inOrder(otp, signup, accounts, tokenIssuer);
            order.verify(otp).verify(OtpChallengeEntity.Purpose.PHONE_REGISTRATION, NUMBER, "123456");
            order.verify(signup).meter(CLIENT);
            order.verify(signup).checkPassword("correct horse battery", "new.user", null);
            order.verify(accounts).provisionWithVerifiedPhone(any(), eq(new PhoneNumber(NUMBER)));
            order.verify(signup).storeCredential(userId, "correct horse battery", BreachedPasswordCheck.Result.CHECKED);
            order.verify(signup).recordAndCompleteInvite("invite-token", userId);
            order.verify(tokenIssuer).openSession(userId, Set.of("sms"), CLIENT);
            verify(loginEvents).record(any());
        }

        @Test
        @DisplayName("provisions with no email and the country as given, so identity's age/region/handle rules apply")
        void provisionsWithoutEmail() {
            provisions();
            service.verify(command(null, null), CLIENT);

            ArgumentCaptor<AccountDirectory.ProvisionCommand> provision =
                    ArgumentCaptor.forClass(AccountDirectory.ProvisionCommand.class);
            verify(accounts).provisionWithVerifiedPhone(provision.capture(), eq(new PhoneNumber(NUMBER)));
            assertThat(provision.getValue().emailAddress()).isNull();
            assertThat(provision.getValue().countryCode()).isEqualTo("IN");
            assertThat(provision.getValue().birthDate()).isEqualTo(LocalDate.of(2000, 1, 1));
            assertThat(provision.getValue().clientFingerprint()).isEqualTo("fp");
        }

        @Test
        @DisplayName("allows no password: no credential, no password check")
        void passwordIsOptional() {
            provisions();
            service.verify(command(null, null), CLIENT);
            verify(signup, never()).checkPassword(any(), any(), any());
            verify(signup, never()).storeCredential(any(), any(), any());
        }

        @Test
        @DisplayName("a taken number is OTP_INVALID, the same answer a wrong code gets, and no session opens")
        void takenNumberIsOtpInvalid() {
            when(accounts.provisionWithVerifiedPhone(any(), any()))
                    .thenReturn(AccountDirectory.ProvisionResult.duplicateContact());

            assertThatThrownBy(() -> service.verify(command(null, null), CLIENT))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.OTP_INVALID));
            verify(tokenIssuer, never()).openSession(any(), any(), any());
            verify(signup, never()).recordAndCompleteInvite(any(), any());
        }

        @Test
        @DisplayName("a wrong code stops before the signup meter or any write")
        void wrongCodeStopsEarly() {
            when(otp.verify(any(), anyString(), anyString())).thenThrow(new NexoraException(ErrorCode.OTP_INVALID));

            assertThatThrownBy(() -> service.verify(command("pw", null), CLIENT))
                    .isInstanceOf(NexoraException.class);
            verifyNoInteractions(signup);
            verify(accounts, never()).provisionWithVerifiedPhone(any(), any());
        }
    }
}
