package com.nexora.identity.domain;

import com.nexora.platform.error.NexoraException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * What {@code PATCH /users/me/preferences} accepts for language and timezone.
 *
 * <p>The locale reaches message catalogues and date formatting, and the zone reaches event reminders and quiet
 * hours — so a value that "looks fine" but does not resolve would fail somewhere far from this endpoint. Both
 * are therefore refused here, at the boundary, with a field error the settings screen can show.
 */
@DisplayName("locale preference validation")
class LocalePreferenceValidationTest {

    @Test
    void canonicalisesARealLocale() {
        assertThat(AccountDirectoryService.normaliseLocale("hi-in")).isEqualTo("hi-IN");
        assertThat(AccountDirectoryService.normaliseLocale("en")).isEqualTo("en");
        assertThat(AccountDirectoryService.normaliseLocale(" ar-EG ")).isEqualTo("ar-EG");
    }

    @Test
    void refusesSomethingThatIsNotALocale() {
        assertThatThrownBy(() -> AccountDirectoryService.normaliseLocale("")).isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> AccountDirectoryService.normaliseLocale("!!"))
                .isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> AccountDirectoryService.normaliseLocale("und"))
                .isInstanceOf(NexoraException.class);
    }

    @Test
    void acceptsIanaZonesAndRefusesOffsets() {
        assertThat(AccountDirectoryService.normaliseTimezone("Europe/Berlin")).isEqualTo("Europe/Berlin");
        assertThat(AccountDirectoryService.normaliseTimezone("Asia/Kolkata")).isEqualTo("Asia/Kolkata");
        // An offset has no DST rules, so "9am" would drift by an hour twice a year.
        assertThatThrownBy(() -> AccountDirectoryService.normaliseTimezone("+05:30"))
                .isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> AccountDirectoryService.normaliseTimezone("Mars/Olympus_Mons"))
                .isInstanceOf(NexoraException.class);
    }
}
