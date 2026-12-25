package com.nexora.privacy.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.infrastructure.ConsentLedgerStore;
import com.nexora.privacy.infrastructure.PrivacySettingsRepository;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("privacy: a minor's birthday visibility is NO_ONE and cannot be changed")
class BirthdayVisibilityMinorLockTest {

    private static final String KEY = "privacy.profile.birthday_visibility";

    private final PrivacySettingsRepository repository = Mockito.mock(PrivacySettingsRepository.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final PrivacySettingsService service = new PrivacySettingsService(repository,
            new PrivacySettingsCodec(new ObjectMapper()), accounts, Mockito.mock(ConsentLedgerStore.class),
            Clock.fixed(PropertiesFixture.fixedNow(), ZoneOffset.UTC));

    private static NexoraPrincipal principal(UUID userId, NexoraPrincipal.AgeBand band) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1, band, Set.of(), null, null,
                "en", null);
    }

    private void authorize(UUID id, NexoraPrincipal.AgeBand band) {
        when(accounts.lockStateForSecurityChange(id)).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
        when(accounts.findById(id)).thenReturn(Optional.of(new AccountDirectory.Account(id, "fixture", "Fixture",
                NexoraPrincipal.AccountState.ACTIVE, band, "en", "UTC", "ROW", null, false, false)));
    }

    @Test
    @DisplayName("a minor sending anything but NO_ONE is refused with MINOR_LOCKED and nothing is written")
    void minorRefused() {
        UUID minor = Uuid7.generate();
        authorize(minor, NexoraPrincipal.AgeBand.MINOR_13_17);
        when(repository.findById(minor)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.update(principal(minor, NexoraPrincipal.AgeBand.MINOR_13_17),
                Map.of(KEY, "FRIENDS")))
                .isInstanceOf(NexoraException.class)
                .satisfies(e -> {
                    NexoraException.FieldError error = ((NexoraException) e).details().get(0);
                    assertThat(error.field()).isEqualTo(KEY);
                    assertThat(error.code()).isEqualTo("MINOR_LOCKED");
                });
        verify(repository, never()).save(any());
    }

    @Test
    @DisplayName("a minor may still send NO_ONE, and resolves to it by default")
    void minorNoOneAccepted() {
        UUID minor = Uuid7.generate();
        authorize(minor, NexoraPrincipal.AgeBand.MINOR_13_17);
        when(repository.findById(minor)).thenReturn(Optional.empty());
        NexoraPrincipal actor = principal(minor, NexoraPrincipal.AgeBand.MINOR_13_17);

        assertThat(service.own(actor).level(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY)).isEqualTo(PrivacyLevel.NO_ONE);
        assertThat(service.update(actor, Map.of(KEY, "NO_ONE")).level(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY))
                .isEqualTo(PrivacyLevel.NO_ONE);
    }

    @Test
    @DisplayName("an adult may widen it")
    void adultAllowed() {
        UUID adult = Uuid7.generate();
        when(repository.findById(adult)).thenReturn(Optional.empty());
        authorize(adult, NexoraPrincipal.AgeBand.ADULT_18_PLUS);

        assertThat(service.update(principal(adult, NexoraPrincipal.AgeBand.ADULT_18_PLUS), Map.of(KEY, "FRIENDS"))
                .level(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY)).isEqualTo(PrivacyLevel.FRIENDS);
    }
}
