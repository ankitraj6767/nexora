package com.nexora.profiles.domain;

import com.nexora.platform.security.NexoraPrincipal.AgeBand;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.profiles.api.ProfileView;
import com.nexora.socialgraph.api.Relationship;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.EnumMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("profiles: the birthday is shown only as far as its owner chose, and never for a minor")
class ProfileBirthdayGateTest {

    private static final UUID OWNER = UUID.randomUUID();
    private static final UUID VIEWER = UUID.randomUUID();
    private static final LocalDate BORN = LocalDate.of(1994, 2, 28);

    private final AtomicInteger dateReads = new AtomicInteger();
    private final Supplier<Optional<LocalDate>> date = () -> {
        dateReads.incrementAndGet();
        return Optional.of(BORN);
    };

    private static PrivacySettings settings(PrivacyLevel birthday, boolean minor) {
        Map<PrivacySetting, Object> values = new EnumMap<>(PrivacySetting.class);
        for (PrivacySetting setting : PrivacySetting.values()) {
            values.put(setting, setting.defaultFor(minor));
        }
        if (birthday != null) {
            values.put(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY, birthday);
        }
        return new PrivacySettings(OWNER, values, Set.of(), minor);
    }

    private static Relationship follower() {
        return new Relationship(VIEWER, OWNER, false, false, true, false, false, false, false, false, -1);
    }

    private static Relationship friend() {
        return new Relationship(VIEWER, OWNER, false, false, true, true, true, false, false, false, 1);
    }

    @Test
    @DisplayName("defaults to NO_ONE for adults and minors alike")
    void defaultIsNoOne() {
        assertThat(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY.defaultFor(false)).isEqualTo(PrivacyLevel.NO_ONE);
        assertThat(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY.defaultFor(true)).isEqualTo(PrivacyLevel.NO_ONE);
        assertThat(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY.minorForcedValue()).isEqualTo(PrivacyLevel.NO_ONE);
        assertThat(PrivacySetting.PROFILE_BIO_VISIBILITY.minorForcedValue()).isNull();
        assertThat(PrivacySetting.byKey("privacy.profile.birthday_visibility"))
                .contains(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY);
    }

    @Nested
    @DisplayName("the owner")
    class Owner {

        @Test
        @DisplayName("always sees their own birthday, year included, even with visibility NO_ONE")
        void seesOwn() {
            ProfileView.Birthday birthday = ProfileService.birthday(true, AgeBand.ADULT_18_PLUS,
                    settings(PrivacyLevel.NO_ONE, false), Relationship.ownAccount(OWNER), date, () -> false);
            assertThat(birthday).isEqualTo(new ProfileView.Birthday(2, 28, 1994));
        }

        @Test
        @DisplayName("a minor still sees their own")
        void minorSeesOwn() {
            ProfileView.Birthday birthday = ProfileService.birthday(true, AgeBand.MINOR_13_17,
                    settings(null, true), Relationship.ownAccount(OWNER), date, () -> false);
            assertThat(birthday).isEqualTo(new ProfileView.Birthday(2, 28, 1994));
        }
    }

    @Nested
    @DisplayName("another viewer")
    class Other {

        @Test
        @DisplayName("sees nothing by default, and the date is never read")
        void defaultHidden() {
            assertThat(ProfileService.birthday(false, AgeBand.ADULT_18_PLUS, settings(null, false), friend(),
                    date, () -> true)).isNull();
            assertThat(dateReads).hasValue(0);
        }

        @Test
        @DisplayName("sees month and day when the level admits them, and no year unless the owner allows it")
        void monthAndDay() {
            PrivacySettings followers = settings(PrivacyLevel.FOLLOWERS, false);
            assertThat(ProfileService.birthday(false, AgeBand.ADULT_18_PLUS, followers, follower(), date,
                    () -> false)).isEqualTo(new ProfileView.Birthday(2, 28, null));
            assertThat(ProfileService.birthday(false, AgeBand.ADULT_18_PLUS, followers, follower(), date,
                    () -> true)).isEqualTo(new ProfileView.Birthday(2, 28, 1994));
        }

        @Test
        @DisplayName("is refused when the level does not admit their relationship")
        void levelRefuses() {
            PrivacySettings friendsOnly = settings(PrivacyLevel.FRIENDS, false);
            assertThat(ProfileService.birthday(false, AgeBand.ADULT_18_PLUS, friendsOnly, follower(), date,
                    () -> true)).isNull();
            assertThat(ProfileService.birthday(false, AgeBand.ADULT_18_PLUS, friendsOnly, friend(), date,
                    () -> true)).isNotNull();
        }

        @Test
        @DisplayName("a signed-out reader needs EVERYONE")
        void anonymous() {
            assertThat(ProfileService.birthday(false, AgeBand.ADULT_18_PLUS, settings(PrivacyLevel.FOLLOWERS, false),
                    null, date, () -> true)).isNull();
            assertThat(ProfileService.birthday(false, AgeBand.ADULT_18_PLUS, settings(PrivacyLevel.EVERYONE, false),
                    null, date, () -> false)).isEqualTo(new ProfileView.Birthday(2, 28, null));
        }

        @Test
        @DisplayName("sees nothing when no date was ever recorded")
        void noDate() {
            assertThat(ProfileService.birthday(false, AgeBand.ADULT_18_PLUS, settings(PrivacyLevel.EVERYONE, false),
                    friend(), Optional::empty, () -> true)).isNull();
        }
    }

    @Nested
    @DisplayName("a minor's account")
    class Minor {

        @Test
        @DisplayName("is never shown to anybody else, even if a permissive value was stored")
        void neverShown() {
            PrivacySettings everyone = settings(PrivacyLevel.EVERYONE, true);
            assertThat(ProfileService.birthday(false, AgeBand.MINOR_13_17, everyone, friend(), date, () -> true))
                    .isNull();
            assertThat(dateReads).hasValue(0);
        }

        @Test
        @DisplayName("an unknown age band is treated as a minor's")
        void unknownBand() {
            assertThat(ProfileService.birthday(false, null, settings(PrivacyLevel.EVERYONE, false), friend(), date,
                    () -> true)).isNull();
        }
    }
}
