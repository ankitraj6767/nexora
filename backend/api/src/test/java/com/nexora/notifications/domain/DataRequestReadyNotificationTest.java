package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Arrays;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@code DATA_REQUEST_READY}: opens the settings page, not the archive, and does not double the export-ready email.
 */
@DisplayName("data-request-ready notification")
class DataRequestReadyNotificationTest {

    @Test
    @DisplayName("opens account settings, whatever the target")
    void opensSettings() {
        assertThat(NotificationCopy.path(NotificationCategory.DATA_REQUEST_READY, "DATA_REQUEST", Uuid7.generate()))
                .isEqualTo("/settings/account");
    }

    @Test
    @DisplayName("is the only category carrying its own email, and is neither critical nor groupable")
    void flags() {
        assertThat(Arrays.stream(NotificationCategory.values()).filter(NotificationCategory::hasOwnEmail))
                .containsExactly(NotificationCategory.DATA_REQUEST_READY);
        assertThat(NotificationCategory.DATA_REQUEST_READY.isCritical()).isFalse();
        assertThat(NotificationCategory.DATA_REQUEST_READY.isGroupable()).isFalse();
    }

    @Test
    @DisplayName("has copy in both shipped languages")
    void hasCopy() {
        for (String locale : new String[]{"en", "hi"}) {
            NotificationCopy.Copy copy = NotificationCopy.of(NotificationCategory.DATA_REQUEST_READY, null,
                    "FULL", locale, "Nexora",
                    "DATA_REQUEST", Uuid7.generate());
            assertThat(copy.body()).as(locale).isNotBlank();
            assertThat(copy.path()).isEqualTo("/settings/account");
        }
    }
}
