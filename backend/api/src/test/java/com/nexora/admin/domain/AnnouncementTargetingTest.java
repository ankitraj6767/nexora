package com.nexora.admin.domain;

import org.junit.jupiter.api.Test;

import java.util.List;

import static com.nexora.admin.domain.AnnouncementService.matches;
import static org.assertj.core.api.Assertions.assertThat;

class AnnouncementTargetingTest {

    private static AnnouncementService.Target target(List<String> platforms, List<String> countries,
                                                     List<String> locales) {
        return new AnnouncementService.Target(platforms, countries, locales);
    }

    @Test
    void anUntargetedAnnouncementReachesEverybody() {
        assertThat(matches(AnnouncementService.Target.EVERYONE, null, null, null)).isTrue();
        assertThat(matches(null, "ios", "IN", "hi")).isTrue();
    }

    @Test
    void platformsMatchCaseInsensitively() {
        var t = target(List.of("android"), List.of(), List.of());
        assertThat(matches(t, "ANDROID", null, null)).isTrue();
        assertThat(matches(t, "ios", null, null)).isFalse();
        assertThat(matches(t, null, null, null)).as("unknown platform is not android").isFalse();
    }

    @Test
    void anUnknownCountryNeverMatchesACountryTarget() {
        var t = target(List.of(), List.of("IN"), List.of());
        assertThat(matches(t, "web", "in", null)).isTrue();
        assertThat(matches(t, "web", "US", null)).isFalse();
        assertThat(matches(t, "web", null, null)).isFalse();
    }

    @Test
    void aLanguageMatchesItsRegionalTags() {
        var t = target(List.of(), List.of(), List.of("hi"));
        assertThat(matches(t, null, null, "hi-IN")).isTrue();
        assertThat(matches(t, null, null, "hi_IN")).isTrue();
        assertThat(matches(t, null, null, "hi")).isTrue();
        assertThat(matches(t, null, null, "en-IN")).isFalse();
        assertThat(matches(t, null, null, "hindi")).as("a prefix is not a language").isFalse();
    }

    @Test
    void listsCombineWithAnd() {
        var t = target(List.of("ios"), List.of("IN"), List.of("en"));
        assertThat(matches(t, "ios", "IN", "en-IN")).isTrue();
        assertThat(matches(t, "android", "IN", "en-IN")).isFalse();
        assertThat(matches(t, "ios", "GB", "en-GB")).isFalse();
    }
}
