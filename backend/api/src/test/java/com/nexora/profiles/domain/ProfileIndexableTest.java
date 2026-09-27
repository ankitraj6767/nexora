package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.EnumMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** {@code ProfileView.indexable}: all four conditions, and each one alone is enough to say no. */
class ProfileIndexableTest {

    private static final UUID USER = UUID.randomUUID();

    private static AccountDirectory.Account account(NexoraPrincipal.AccountState state,
                                                    NexoraPrincipal.AgeBand age) {
        return new AccountDirectory.Account(USER, "someone", "Someone", state, age, "en-IN", "Asia/Kolkata",
                "IN", "IN", false, false);
    }

    private static PrivacySettings settings(boolean indexing, PrivacyLevel visibility, boolean minor) {
        Map<PrivacySetting, Object> values = new EnumMap<>(PrivacySetting.class);
        for (PrivacySetting setting : PrivacySetting.values()) {
            values.put(setting, setting.defaultFor(minor));
        }
        values.put(PrivacySetting.SEARCH_ENGINE_INDEXING, indexing);
        values.put(PrivacySetting.PROFILE_VISIBILITY, visibility);
        return new PrivacySettings(USER, values, Set.of(), minor);
    }

    @Test
    @DisplayName("an active adult, public to everyone, who opted in, is indexable")
    void allFour() {
        assertThat(ProfileService.indexable(
                account(NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS),
                settings(true, PrivacyLevel.EVERYONE, false))).isTrue();
    }

    @Test
    @DisplayName("the default — not opted in — is not indexable")
    void notOptedIn() {
        assertThat(ProfileService.indexable(
                account(NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS),
                PrivacySettings.defaults(USER, false))).isFalse();
    }

    @Test
    @DisplayName("a profile not visible to everyone is not indexable, even opted in")
    void notPublic() {
        assertThat(ProfileService.indexable(
                account(NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS),
                settings(true, PrivacyLevel.FOLLOWERS, false))).isFalse();
    }

    @Test
    @DisplayName("a minor is never indexable, whatever the settings say")
    void minor() {
        assertThat(ProfileService.indexable(
                account(NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.MINOR_13_17),
                settings(true, PrivacyLevel.EVERYONE, true))).isFalse();
    }

    @Test
    @DisplayName("an account that is not active is not indexable")
    void notActive() {
        for (NexoraPrincipal.AccountState state : NexoraPrincipal.AccountState.values()) {
            if (state == NexoraPrincipal.AccountState.ACTIVE) {
                continue;
            }
            assertThat(ProfileService.indexable(account(state, NexoraPrincipal.AgeBand.ADULT_18_PLUS),
                    settings(true, PrivacyLevel.EVERYONE, false))).as(state.name()).isFalse();
        }
    }
}
