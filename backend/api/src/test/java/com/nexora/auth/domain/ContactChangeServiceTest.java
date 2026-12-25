package com.nexora.auth.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Changing an account's email address.
 *
 * <h2>What is actually being protected</h2>
 * The email address is the only recovery factor most accounts have, so moving it is the single most valuable
 * action a stolen session can take: it converts a temporary hold on an account into a permanent one. Every
 * assertion below is about one of the controls that makes that harder, and two of them are assertions about
 * mail — which is unusual in a unit test and is the point, because the mail *is* the control.
 *
 * <h2>The enumeration case is the one most likely to regress</h2>
 * {@link Availability#doesNotRevealThatAnAddressIsTaken()} exists because the natural way to write this endpoint
 * is to refuse a taken address with a clear error. That turns any signed-in account into an oracle for "does
 * this person have a Nexora account", answerable for any address, for free, forever. The uniform response is
 * deliberate and looks like a bug unless it is pinned.
 */
class ContactChangeServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T12:00:00Z");
    private static final UUID USER = Uuid7.generate();
    private static final UUID SESSION = Uuid7.generate();
    private static final String CURRENT = "priya@example.com";
    private static final String NEW = "priya.new@example.org";

    private final OtpService otp = Mockito.mock(OtpService.class);
    private final com.nexora.auth.infrastructure.PasswordResetRepository resets = Mockito.mock(com.nexora.auth.infrastructure.PasswordResetRepository.class);
    private final com.nexora.auth.infrastructure.MfaChallengeRepository mfaChallenges = Mockito.mock(com.nexora.auth.infrastructure.MfaChallengeRepository.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final AuthMailer mailer = Mockito.mock(AuthMailer.class);
    private final SessionService sessions = Mockito.mock(SessionService.class);
    private final RateLimiter rateLimiter = Mockito.mock(RateLimiter.class);
    /**
     * Mocked rather than exercised.
     *
     * <p>The alert this publishes is worth asserting, and it is asserted where it can be observed end to end —
     * a unit test can only check that {@code publish} was called with a record, which is a restatement of the
     * line above it. What matters about a security alert is that it survives the drain and lands in the
     * recipient's tray past the preference and budget gates, and that is a suite-level property.
     */
    private final com.nexora.platform.event.DomainEventPublisher events =
            Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class);

    private final ContactChangeService service = new ContactChangeService(
            otp, accounts, mailer, sessions, rateLimiter, events,
            Clock.fixed(NOW, ZoneOffset.UTC), resets, mfaChallenges);

    private static ClientContext client() {
        return new ClientContext("web", "1.0.0", "device-1", "203.0.113.4", "ua", null);
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(
                USER, SESSION, Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T2,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("password", "totp"),
                null, null, "en", null);
    }

    @BeforeEach
    void setUp() {
        when(accounts.primaryEmailAddress(USER)).thenReturn(Optional.of(CURRENT));
        when(accounts.lockStateForSecurityChange(USER)).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
        when(accounts.lastCompletedContactChange(USER, "EMAIL")).thenReturn(Optional.empty());
        when(accounts.isCurrentPrimaryEmail(eq(USER), anyString())).thenReturn(false);
        when(accounts.isEmailTakenByVerifiedAccount(anyString())).thenReturn(false);
        when(accounts.recordContactChangeRequest(eq(USER), eq("EMAIL"), anyString(), any()))
                .thenReturn(Uuid7.generate());
        when(otp.issue(any(), any(), any(), anyString(), any())).thenReturn(
                new OtpService.IssuedCode(Uuid7.generate(), "123456", NOW.plusSeconds(600),
                        Duration.ofMinutes(10)));
    }

    @Nested
    @DisplayName("requesting a change")
    class Requesting {

        @Test
        void sendsACodeToTheNewAddress() {
            service.requestEmailChange(principal(), NEW, client());

            verify(mailer).sendContactChangeCode(eq(NEW), eq("123456"), any(), eq("en"));
        }

        /**
         * The control. An attacker with a session moves the address; the only message the real owner is
         * guaranteed to be able to read is the one to the address being moved away from.
         */
        @Test
        @DisplayName("alerts the current address on the request, not only on completion")
        void alertsTheOldAddressImmediately() {
            service.requestEmailChange(principal(), NEW, client());

            verify(mailer).sendContactChangeAlert(CURRENT, false, "en");
        }

        /** Recorded before any code is sent, because an unconfirmed attempt is the interesting one. */
        @Test
        void recordsTheAttemptBeforeSendingAnything() {
            service.requestEmailChange(principal(), NEW, client());

            verify(accounts).recordContactChangeRequest(eq(USER), eq("EMAIL"), eq(NEW), eq(NOW));
        }

        /** Rate limited on the send path: this endpoint emails a caller-chosen address. */
        @Test
        void consumesTheSendRateLimit() {
            service.requestEmailChange(principal(), NEW, client());

            verify(rateLimiter).consumeAllOrThrow(any());
        }

        /**
         * Folding is asked of {@code identity}, not recomputed here.
         *
         * <p>`Priya+news@gmail.com` and `priya@gmail.com` are one mailbox. Accepting the cosmetic change would
         * consume the cooling period and leave the user unable to make the real one for a week.
         */
        @Test
        void refusesTheAddressAlreadyInUse() {
            when(accounts.isCurrentPrimaryEmail(USER, CURRENT)).thenReturn(true);

            assertThatThrownBy(() -> service.requestEmailChange(principal(), CURRENT, client()))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.CONTACT_NOT_ACCEPTED);
        }
    }

    @Nested
    @DisplayName("availability")
    class Availability {

        /**
         * A taken address gets no mail and produces an indistinguishable response.
         *
         * <p>Without this, any signed-in account can test any address for existence. The alert to the owner
         * still goes out, so the person whose account is being targeted is told either way — which is the
         * asymmetry the design is built on.
         */
        @Test
        void doesNotRevealThatAnAddressIsTaken() {
            when(accounts.isEmailTakenByVerifiedAccount(NEW)).thenReturn(true);

            ContactChangeService.Requested taken =
                    service.requestEmailChange(principal(), NEW, client());

            verify(otp, never()).issue(any(), any(), any(), anyString(), any());
            verify(mailer, never()).sendContactChangeCode(anyString(), anyString(), any(), anyString());
            // Still alerted, and still answered with a change id and the same notice.
            verify(mailer).sendContactChangeAlert(CURRENT, false, "en");
            assertThat(taken.changeId()).isNotNull();
            assertThat(taken.notice()).contains("If that address is available");
        }

        /** And the notice is byte-identical to the available case, which is what "uniform" means. */
        @Test
        void answersWithTheSameNoticeEitherWay() {
            String available = service.requestEmailChange(principal(), NEW, client()).notice();

            when(accounts.isEmailTakenByVerifiedAccount(NEW)).thenReturn(true);
            String taken = service.requestEmailChange(principal(), NEW, client()).notice();

            assertThat(taken).isEqualTo(available);
        }
    }

    @Nested
    @DisplayName("the cooling period")
    class CoolingPeriod {

        @Test
        void allowsTheFirstEverChange() {
            when(accounts.lastCompletedContactChange(USER, "EMAIL")).thenReturn(Optional.empty());

            assertThat(service.requestEmailChange(principal(), NEW, client())).isNotNull();
        }

        @Test
        void refusesASecondChangeInsideTheWindow() {
            when(accounts.lastCompletedContactChange(USER, "EMAIL"))
                    .thenReturn(Optional.of(NOW.minus(Duration.ofDays(2))));

            assertThatThrownBy(() -> service.requestEmailChange(principal(), NEW, client()))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.CONTACT_CHANGE_TOO_SOON);
        }

        @Test
        void allowsOnceTheWindowHasElapsed() {
            when(accounts.lastCompletedContactChange(USER, "EMAIL"))
                    .thenReturn(Optional.of(NOW.minus(ContactChangeService.COOLING_PERIOD)));

            assertThat(service.requestEmailChange(principal(), NEW, client())).isNotNull();
        }

        /**
         * The refusal carries a duration so a client can show a date instead of a spinner.
         *
         * <p>This is why the code is a 422 rather than a 429 — a 429 invites a retry loop against a rule
         * measured in days.
         */
        @Test
        void reportsHowLongIsLeft() {
            when(accounts.lastCompletedContactChange(USER, "EMAIL"))
                    .thenReturn(Optional.of(NOW.minus(Duration.ofDays(5))));

            assertThatThrownBy(() -> service.requestEmailChange(principal(), NEW, client()))
                    .isInstanceOfSatisfying(NexoraException.class, e ->
                            assertThat(e.meta()).containsKey("retryAfterSeconds"));
        }

        /**
         * Re-checked on confirm, not only on request.
         *
         * <p>Two requests can be outstanding at once — the first mail may simply have arrived late — so
         * checking only on the way in would let a second confirmation land straight after the first and defeat
         * the window entirely.
         */
        @Test
        void isCheckedAgainOnConfirmation() {
            when(accounts.lastCompletedContactChange(USER, "EMAIL"))
                    .thenReturn(Optional.of(NOW.minus(Duration.ofDays(1))));

            assertThatThrownBy(() ->
                    service.confirmEmailChange(principal(), Uuid7.generate(), NEW, "123456", client()))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.CONTACT_CHANGE_TOO_SOON);

            verify(otp, never()).verify(any(), anyString(), anyString());
        }
    }

    @Nested
    @DisplayName("confirming a change")
    class Confirming {

        private UUID changeId;

        @BeforeEach
        void stubVerification() {
            changeId = Uuid7.generate();
            OtpChallengeEntity challenge = Mockito.mock(OtpChallengeEntity.class);
            when(challenge.getUserId()).thenReturn(USER);
            when(otp.verify(eq(OtpChallengeEntity.Purpose.CONTACT_CHANGE), eq(NEW), eq("123456")))
                    .thenReturn(challenge);
            when(accounts.completePrimaryEmailChange(USER, changeId, NEW, NOW)).thenReturn(CURRENT);
            when(sessions.revokeAllOthers(any(), eq(false))).thenReturn(3);
        }

        @Test
        void swapsTheAddressAndReportsTheEndedSessions() {
            ContactChangeService.Completed done =
                    service.confirmEmailChange(principal(), changeId, NEW, "123456", client());

            verify(accounts).completePrimaryEmailChange(USER, changeId, NEW, NOW);
            verify(resets).invalidateOutstanding(USER, NOW);
            verify(otp).invalidateAccountRecovery(USER, NOW);
            verify(mfaChallenges).supersedeForUser(USER, NOW);
            assertThat(done.otherSessionsEnded()).isEqualTo(3);
        }

        /** Like a password change: if this was an attacker the owner keeps a session, and vice versa. */
        @Test
        void endsEveryOtherSession() {
            service.confirmEmailChange(principal(), changeId, NEW, "123456", client());

            verify(sessions).revokeAllOthers(any(), eq(false));
        }

        /**
         * The quiet overload, so one action does not produce two security-tab entries.
         *
         * <p>Pinned with {@code eq(false)} rather than {@code anyBoolean()}, because the value of that argument is
         * the entire reason the overload exists. A verification that accepted either would also pass against the
         * version where this path raised {@code OTHER_SESSIONS_SIGNED_OUT} next to {@code PRIMARY_EMAIL_CHANGED},
         * which made one email change read as two separate incidents in the security tab.
         */
        @Test
        void endsThoseSessionsWithoutRaisingASecondAlert() {
            service.confirmEmailChange(principal(), changeId, NEW, "123456", client());

            verify(sessions, Mockito.never()).revokeAllOthers(any());
            verify(sessions).revokeAllOthers(any(), eq(false));
        }

        /**
         * The change itself raises the alert.
         *
         * <p>The mail to the previous address is asserted below and is not a substitute: it reaches somebody who
         * still has the old mailbox, and taking that mailbox away is the whole reason an attacker changes the
         * address. The in-app alert is the copy that reaches the session.
         */
        @Test
        void raisesASecurityAlertForTheChange() {
            service.confirmEmailChange(principal(), changeId, NEW, "123456", client());

            verify(events).publish(Mockito.argThat(published ->
                    published instanceof com.nexora.auth.api.SecurityEvents.AccountSecurityChanged changed
                            && changed.subjectUserId().equals(USER)
                            && changed.kind()
                                    == com.nexora.auth.api.SecurityEvents.Kind.PRIMARY_EMAIL_CHANGED
                            // Carries the session count so the notice can say how many devices were signed out,
                            // and carries neither address: a notification row outlives the change and lands in
                            // a data export.
                            && changed.affectedCount() == 3));
        }

        @Test
        void tellsTheOldAddressItHappened() {
            service.confirmEmailChange(principal(), changeId, NEW, "123456", client());

            verify(mailer).sendContactChangeAlert(CURRENT, true, "en");
        }

        /**
         * A valid code issued to a different account is refused, and reported as simply invalid.
         *
         * <p>Distinguishing "that code belongs to someone else" would confirm that a change to this address is
         * in flight on another account — and the address is attacker-chosen, so that is an oracle.
         */
        @Test
        void refusesACodeIssuedToAnotherAccount() {
            OtpChallengeEntity other = Mockito.mock(OtpChallengeEntity.class);
            when(other.getUserId()).thenReturn(Uuid7.generate());
            when(otp.verify(any(), anyString(), anyString())).thenReturn(other);

            assertThatThrownBy(() ->
                    service.confirmEmailChange(principal(), changeId, NEW, "123456", client()))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.OTP_INVALID);

            verify(accounts, never()).completePrimaryEmailChange(any(), any(), anyString(), any());
        }

        /** An unattached challenge cannot move anybody's address. */
        @Test
        void refusesAChallengeWithNoAccountAttached() {
            OtpChallengeEntity orphan = Mockito.mock(OtpChallengeEntity.class);
            when(orphan.getUserId()).thenReturn(null);
            when(otp.verify(any(), anyString(), anyString())).thenReturn(orphan);

            assertThatThrownBy(() ->
                    service.confirmEmailChange(principal(), changeId, NEW, "123456", client()))
                    .isInstanceOf(NexoraException.class);

            verify(accounts, never()).completePrimaryEmailChange(any(), any(), anyString(), any());
        }
    }
}
