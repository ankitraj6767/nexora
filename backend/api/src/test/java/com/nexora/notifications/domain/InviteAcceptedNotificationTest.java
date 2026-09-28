package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** {@code INVITE_ACCEPTED}: discretionary, one row per person, copy in both locales that names the actor. */
@DisplayName("INVITE_ACCEPTED notification")
class InviteAcceptedNotificationTest {

    @Test
    void isADiscretionaryPerPersonCategory() {
        assertThat(NotificationCategory.INVITE_ACCEPTED.isCritical()).isFalse();
        assertThat(NotificationCategory.INVITE_ACCEPTED.isGroupable()).isFalse();
        assertThat(NotificationCategory.INVITE_ACCEPTED.isEmailByDefault()).isFalse();
        assertThat(NotificationCategory.INVITE_ACCEPTED.hasOwnEmail()).isFalse();
    }

    @Test
    void copyNamesTheNewAccountInBothLocales() {
        for (String locale : new String[]{"en", "hi"}) {
            NotificationCopy.Copy copy = NotificationCopy.of(NotificationCategory.INVITE_ACCEPTED, "Ravi",
                    "SENDER_ONLY", locale, "Nexora", "USER", null);
            assertThat(copy.body()).as(locale).contains("Ravi");
        }
    }
}
