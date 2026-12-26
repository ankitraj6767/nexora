package com.nexora.identity.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.HandlePolicy;
import com.nexora.identity.api.PhoneNumber;
import com.nexora.identity.infrastructure.ContactChangeRepository;
import com.nexora.identity.infrastructure.EmailRepository;
import com.nexora.identity.infrastructure.HandleHistoryStore;
import com.nexora.identity.infrastructure.PhoneRepository;
import com.nexora.identity.infrastructure.ReservedHandleRepository;
import com.nexora.identity.infrastructure.SignupAttemptRepository;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.identity.infrastructure.UserRoleRepository;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Optional;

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
 * {@link AccountDirectoryService#provisionWithVerifiedPhone}: the same admission rules as email provisioning, and a
 * contact that is a verified phone with no email.
 */
@DisplayName("phone-first provisioning")
class PhoneFirstProvisioningTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final PhoneNumber PHONE = new PhoneNumber("+919876543210");

    private final UserRepository users = Mockito.mock(UserRepository.class);
    private final EmailRepository emails = Mockito.mock(EmailRepository.class);
    private final UserRoleRepository roles = Mockito.mock(UserRoleRepository.class);
    private final ReservedHandleRepository reserved = Mockito.mock(ReservedHandleRepository.class);
    private final SignupAttemptRepository attempts = Mockito.mock(SignupAttemptRepository.class);
    private final PhoneRepository phones = Mockito.mock(PhoneRepository.class);
    private final HandleHistoryStore history = Mockito.mock(HandleHistoryStore.class);
    private final SignupClusterDetector clusters = Mockito.mock(SignupClusterDetector.class);

    private final com.nexora.platform.event.DomainEventPublisher events =
            Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class);
    /** Mockito.mock() infers the type from the field, so no raw ObjectProvider is passed. */
    private final ObjectProvider<com.nexora.platform.config.EffectiveLimits> effectiveLimits = Mockito.mock();
    private final AccountDirectoryService directory = new AccountDirectoryService(users, emails, roles, reserved,
            attempts, Mockito.mock(ContactChangeRepository.class), phones, Mockito.mock(PrincipalLoader.class),
            Clock.fixed(NOW, ZoneOffset.UTC), PropertiesFixture.defaults(), history,
            new HandlePolicy(Duration.ofDays(14), Duration.ofDays(30)), clusters, effectiveLimits, events);

    PhoneFirstProvisioningTest() {
        org.springframework.test.util.ReflectionTestUtils.setField(directory, "entityManager",
                Mockito.mock(jakarta.persistence.EntityManager.class));
        when(users.saveAndFlush(any(UserEntity.class))).thenAnswer(invocation -> invocation.getArgument(0));
    }

    private static AccountDirectory.ProvisionCommand command(String handle, LocalDate birthDate, String country) {
        return new AccountDirectory.ProvisionCommand(handle, "Phone Person", null, birthDate, "ROW", country,
                "en-IN", "Asia/Kolkata", "203.0.113.7", null, "fp");
    }

    @Test
    @DisplayName("creates an ACTIVE account with a verified phone, no email row, and the country's region")
    void createsActiveWithPhoneOnly() {
        AccountDirectory.ProvisionResult result =
                directory.provisionWithVerifiedPhone(command("phone.person", LocalDate.of(1995, 5, 5), "DE"), PHONE);

        assertThat(result.wasCreated()).isTrue();
        assertThat(result.emailId()).isNull();

        ArgumentCaptor<UserEntity> user = ArgumentCaptor.forClass(UserEntity.class);
        verify(users).save(user.capture());
        assertThat(user.getValue().getState()).isEqualTo(NexoraPrincipal.AccountState.ACTIVE);
        assertThat(user.getValue().getRegion()).isEqualTo("EU_UK");

        ArgumentCaptor<PhoneEntity> phone = ArgumentCaptor.forClass(PhoneEntity.class);
        verify(phones).save(phone.capture());
        assertThat(phone.getValue().isVerified()).isTrue();
        assertThat(phone.getValue().getE164()).isEqualTo(PHONE.e164());
        verify(emails, never()).save(any());
    }

    @Test
    @DisplayName("publishes UserRegistered (PHONE, ACTIVE, band and region only) and UserVerified(PHONE)")
    void publishesRegistrationEvents() {
        directory.provisionWithVerifiedPhone(command("phone.person", LocalDate.of(1995, 5, 5), "DE"), PHONE);

        ArgumentCaptor<com.nexora.platform.event.DomainEvent> published =
                ArgumentCaptor.forClass(com.nexora.platform.event.DomainEvent.class);
        verify(events, Mockito.times(2)).publish(published.capture());
        assertThat(published.getAllValues().get(0)).isInstanceOfSatisfying(
                com.nexora.identity.api.IdentityEvents.UserRegistered.class, e -> {
                    assertThat(e.method()).isEqualTo("PHONE");
                    assertThat(e.initialState()).isEqualTo(NexoraPrincipal.AccountState.ACTIVE);
                    assertThat(e.region()).isEqualTo("EU_UK");
                    assertThat(e.ageBand()).isEqualTo(NexoraPrincipal.AgeBand.ADULT_18_PLUS);
                });
        assertThat(published.getAllValues().get(1)).isInstanceOfSatisfying(
                com.nexora.identity.api.IdentityEvents.UserVerified.class,
                e -> assertThat(e.channel()).isEqualTo("PHONE"));
    }

    @Test
    @DisplayName("transitionState publishes UserStateChanged without the free-text reason, and nothing when idempotent")
    void publishesStateChanges() {
        UserEntity user = UserEntity.register(Uuid7.generate(), "someone", "Some One", LocalDate.of(1990, 1, 1),
                "IN", "IN", "en-IN", "Asia/Kolkata", NOW);
        user.activate(NOW);
        when(users.findByIdForUpdate(user.getId())).thenReturn(Optional.of(user));

        directory.transitionState(user.getId(), NexoraPrincipal.AccountState.DEACTIVATED, "owner: private words",
                NOW);
        ArgumentCaptor<com.nexora.identity.api.IdentityEvents.UserStateChanged> changed =
                ArgumentCaptor.forClass(com.nexora.identity.api.IdentityEvents.UserStateChanged.class);
        verify(events).publish(changed.capture());
        assertThat(changed.getValue().previousState()).isEqualTo(NexoraPrincipal.AccountState.ACTIVE);
        assertThat(changed.getValue().newState()).isEqualTo(NexoraPrincipal.AccountState.DEACTIVATED);
        assertThat(new com.fasterxml.jackson.databind.ObjectMapper().findAndRegisterModules()
                .valueToTree(changed.getValue()).toString()).doesNotContain("private words");

        Mockito.clearInvocations(events);
        directory.transitionState(user.getId(), NexoraPrincipal.AccountState.DEACTIVATED, "again", NOW);
        verify(events, never()).publish(any());
    }

    @Test
    @DisplayName("records a PHONE signup attempt and feeds the clustering detector")
    void recordsTheAttemptAndClusters() {
        directory.provisionWithVerifiedPhone(command("phone.person", LocalDate.of(1995, 5, 5), "IN"), PHONE);

        ArgumentCaptor<SignupAttemptEntity> attempt = ArgumentCaptor.forClass(SignupAttemptEntity.class);
        verify(attempts).saveAndFlush(attempt.capture());
        assertThat(attempt.getValue()).extracting("method").isEqualTo(SignupAttemptEntity.Method.PHONE.name());
        verify(clusters).observe(any(), eq("203.0.113.7"), isNull(), eq("fp"));
    }

    @Test
    @DisplayName("refuses under-13 exactly as email provisioning does")
    void enforcesTheAgeGate() {
        assertThatThrownBy(() -> directory.provisionWithVerifiedPhone(
                command("young.one", NOW.atZone(ZoneOffset.UTC).toLocalDate().minusYears(12), "IN"), PHONE))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.AGE_REQUIREMENT_NOT_MET));
        verify(phones, never()).save(any());
    }

    @Test
    @DisplayName("refuses a taken handle exactly as email provisioning does")
    void enforcesHandleRules() {
        when(users.existsByHandle(anyString())).thenReturn(true);
        assertThatThrownBy(() -> directory.provisionWithVerifiedPhone(
                command("taken.handle", LocalDate.of(1995, 5, 5), "IN"), PHONE))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.HANDLE_TAKEN));
    }

    @Test
    @DisplayName("a number already verified elsewhere creates nothing and reports DUPLICATE_CONTACT")
    void duplicateNumber() {
        when(phones.findVerifiedByNormalized(PHONE.e164())).thenReturn(Optional.of(
                PhoneEntity.verified(Uuid7.generate(), Uuid7.generate(), PHONE.e164(), new byte[32], NOW)));

        AccountDirectory.ProvisionResult result =
                directory.provisionWithVerifiedPhone(command("phone.person", LocalDate.of(1995, 5, 5), "IN"), PHONE);

        assertThat(result.wasCreated()).isFalse();
        verify(users, never()).saveAndFlush(any());
        verify(clusters).observe(isNull(), eq("203.0.113.7"), isNull(), eq("fp"));
    }

    @Test
    @DisplayName("refuses a command that carries an email: that is the other path")
    void refusesAnEmail() {
        AccountDirectory.ProvisionCommand withEmail = new AccountDirectory.ProvisionCommand("x.person", "X",
                "x@example.com", LocalDate.of(1995, 5, 5), "ROW", "IN", "en", "UTC", "203.0.113.7", null, null);
        assertThatThrownBy(() -> directory.provisionWithVerifiedPhone(withEmail, PHONE))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
