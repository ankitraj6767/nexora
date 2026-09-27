package com.nexora.users.api;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.users.api.NotificationPreferences.Channel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The preference document's pure behaviour.
 *
 * <p>The first test is a regression: {@code with} copied the channel map with {@code new EnumMap<>(map)}, which
 * throws for an empty non-EnumMap — so every account that had never customised anything got a {@code 500} on
 * its first {@code PATCH /users/me/notification-preferences}. Found by driving the settings screen, not by
 * reading.
 */
@DisplayName("notification preferences")
class NotificationPreferencesTest {

    @Test
    void theFirstChangeFromDefaultsDoesNotThrow() {
        NotificationPreferences changed = NotificationPreferences.defaults()
                .with(NotificationCategory.REACTION, Set.of(Channel.PUSH));

        assertThat(changed.allows(NotificationCategory.REACTION, Channel.PUSH)).isTrue();
        assertThat(changed.allows(NotificationCategory.REACTION, Channel.IN_APP)).isFalse();
        // Everything unmentioned stays at the default, which is on.
        assertThat(changed.allows(NotificationCategory.COMMENT, Channel.IN_APP)).isTrue();
    }

    @Test
    void successiveChangesAccumulate() {
        NotificationPreferences changed = NotificationPreferences.defaults()
                .with(NotificationCategory.REACTION, Set.of())
                .with(NotificationCategory.COMMENT, Set.of(Channel.IN_APP));

        assertThat(changed.allowsAnywhere(NotificationCategory.REACTION)).isFalse();
        assertThat(changed.allows(NotificationCategory.COMMENT, Channel.IN_APP)).isTrue();
        assertThat(changed.allows(NotificationCategory.COMMENT, Channel.EMAIL)).isFalse();
    }

    @Test
    void criticalCategoriesCannotBeOff() {
        NotificationPreferences changed = NotificationPreferences.defaults()
                .with(NotificationCategory.SECURITY_ALERT, Set.of());

        assertThat(changed.allows(NotificationCategory.SECURITY_ALERT, Channel.IN_APP)).isTrue();
        assertThat(changed.allowsAnywhere(NotificationCategory.SECURITY_ALERT)).isTrue();
    }

    @Test
    void emailDefaultsOnOnlyForWhatSomebodyWouldBeSorryToMiss() {
        NotificationPreferences defaults = NotificationPreferences.defaults();
        assertThat(defaults.allows(NotificationCategory.FRIEND_REQUEST, Channel.EMAIL)).isTrue();
        assertThat(defaults.allows(NotificationCategory.EVENT_INVITE, Channel.EMAIL)).isTrue();
        assertThat(defaults.allows(NotificationCategory.SECURITY_ALERT, Channel.EMAIL)).isTrue();
        assertThat(defaults.allows(NotificationCategory.REACTION, Channel.EMAIL)).isFalse();
        assertThat(defaults.allows(NotificationCategory.MESSAGE, Channel.EMAIL)).isFalse();
        // Push and in-app stay on by default.
        assertThat(defaults.allows(NotificationCategory.REACTION, Channel.PUSH)).isTrue();
        // An explicit choice beats the default in both directions.
        assertThat(defaults.with(NotificationCategory.REACTION, Set.of(Channel.EMAIL))
                .allows(NotificationCategory.REACTION, Channel.EMAIL)).isTrue();
    }

    @Test
    void quietHoursWrapMidnight() {
        NotificationPreferences quiet = NotificationPreferences.defaults().withQuietHours(22, 7);
        assertThat(quiet.isQuietAt(23)).isTrue();
        assertThat(quiet.isQuietAt(3)).isTrue();
        assertThat(quiet.isQuietAt(7)).isFalse();
        assertThat(quiet.isQuietAt(12)).isFalse();
    }
}
