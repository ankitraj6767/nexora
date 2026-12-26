package com.nexora.identity.domain;

import com.nexora.identity.api.HandlePolicy;
import com.nexora.identity.infrastructure.ContactChangeRepository;
import com.nexora.identity.infrastructure.EmailRepository;
import com.nexora.identity.infrastructure.HandleHistoryStore;
import com.nexora.identity.infrastructure.PhoneRepository;
import com.nexora.identity.infrastructure.ReservedHandleRepository;
import com.nexora.identity.infrastructure.SignupAttemptRepository;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.identity.infrastructure.UserRoleRepository;
import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The profile-cache keys identity's writes make stale: {@code handle:<old>} and {@code handle:<new>} on a handle
 * change, {@code prof:<userId>} on a handle, display-name or account-state change — evicted loudly, so an
 * unreachable cache fails the write.
 */
@DisplayName("identity: profile cache eviction on account writes")
class AccountDirectoryCacheEvictionTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");

    private final UserRepository users = Mockito.mock(UserRepository.class);
    private final CachePort cache = Mockito.mock(CachePort.class);
    /** Mockito.mock() infers the type from the field, so no raw ObjectProvider is passed. */
    private final ObjectProvider<com.nexora.platform.config.EffectiveLimits> effectiveLimits = Mockito.mock();
    private final AccountDirectoryService directory = new AccountDirectoryService(users,
            Mockito.mock(EmailRepository.class), Mockito.mock(UserRoleRepository.class),
            Mockito.mock(ReservedHandleRepository.class), Mockito.mock(SignupAttemptRepository.class),
            Mockito.mock(ContactChangeRepository.class), Mockito.mock(PhoneRepository.class),
            Mockito.mock(PrincipalLoader.class), Clock.fixed(NOW, ZoneOffset.UTC), PropertiesFixture.defaults(),
            Mockito.mock(HandleHistoryStore.class), new HandlePolicy(Duration.ofDays(14), Duration.ofDays(30)),
            Mockito.mock(SignupClusterDetector.class), effectiveLimits,
            Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class), cache);

    AccountDirectoryCacheEvictionTest() {
        org.springframework.test.util.ReflectionTestUtils.setField(directory, "entityManager",
                Mockito.mock(jakarta.persistence.EntityManager.class));
    }

    private UserEntity activeUser(String handle) {
        UserEntity user = UserEntity.register(Uuid7.generate(), handle, "Asha", LocalDate.of(1995, 1, 1), "IN", "IN",
                "en-IN", "Asia/Kolkata", NOW.minus(Duration.ofDays(400)));
        user.activate(NOW.minus(Duration.ofDays(399)));
        when(users.findById(user.getId())).thenReturn(Optional.of(user));
        when(users.findByIdForUpdate(user.getId())).thenReturn(Optional.of(user));
        when(users.saveAndFlush(any(UserEntity.class))).thenAnswer(invocation -> invocation.getArgument(0));
        return user;
    }

    @Test
    @DisplayName("a handle change evicts the old and the new handle and the projection")
    void handleChange() {
        UserEntity user = activeUser("asha_old");

        directory.changeHandle(user.getId(), "Asha_New", NOW);

        verify(cache).evictAll(CacheNamespace.HANDLE_TO_ID,
                List.of(CacheKey.of("asha_old"), CacheKey.of("asha_new")));
        verify(cache).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(user.getId())));
    }

    @Test
    @DisplayName("a display-name change evicts the projection")
    void displayNameChange() {
        UserEntity user = activeUser("asha");
        when(effectiveLimits.getIfAvailable()).thenReturn(null);

        directory.changeDisplayName(user.getId(), "Asha Rao");

        verify(cache).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(user.getId())));
    }

    @Test
    @DisplayName("an account-state change (UserStateChanged) evicts the projection")
    void stateChange() {
        UserEntity user = activeUser("asha");

        directory.transitionState(user.getId(), NexoraPrincipal.AccountState.DEACTIVATED, "test", NOW);

        verify(cache).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(user.getId())));
        assertThat(user.getState()).isEqualTo(NexoraPrincipal.AccountState.DEACTIVATED);
    }

    @Test
    @DisplayName("a state change whose eviction cannot be confirmed fails")
    void evictionFailureFailsTheWrite() {
        UserEntity user = activeUser("asha");
        doThrow(new CachePort.CacheEvictionFailedException("down", null))
                .when(cache).evictAll(eq(CacheNamespace.PROFILE), any());
        UUID id = user.getId();

        assertThatThrownBy(() -> directory.transitionState(id, NexoraPrincipal.AccountState.DEACTIVATED, "test", NOW))
                .isInstanceOf(CachePort.CacheEvictionFailedException.class);
    }
}
