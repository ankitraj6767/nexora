package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.profiles.infrastructure.ProfileRepository;
import com.nexora.socialgraph.api.SocialGraph;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@DisplayName("people-search profile source privacy")
class ProfileDirectorySearchPrivacyTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    private final UUID publicUser = UUID.randomUUID();
    private final UUID hiddenUser = UUID.randomUUID();
    private final ProfileRepository profiles = mock(ProfileRepository.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final SocialGraph graph = mock(SocialGraph.class);
    private final PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
    private final ProfileDirectoryService directory = new ProfileDirectoryService(profiles, accounts, graph, privacy);

    @Test
    void onlyAnUnrestrictedPublicBioIsIndexable() {
        var profile = profile(publicUser, "fixture bio");
        when(profiles.findById(publicUser)).thenReturn(Optional.of(profile));
        when(accounts.findById(publicUser)).thenReturn(Optional.of(account(publicUser)));
        when(graph.counts(publicUser)).thenReturn(SocialGraph.Counts.ZERO);
        when(privacy.settingsOf(publicUser)).thenReturn(PrivacySettings.defaults(publicUser, false));
        assertThat(directory.indexable(publicUser).orElseThrow().bio()).isEqualTo("fixture bio");

        for (PrivacySetting setting : List.of(PrivacySetting.PROFILE_BIO_VISIBILITY,
                PrivacySetting.PROFILE_VISIBILITY, PrivacySetting.PROFILE_SEARCHABILITY)) {
            when(privacy.settingsOf(publicUser)).thenReturn(new PrivacySettings(publicUser,
                    Map.of(setting, PrivacyLevel.FRIENDS), Set.of(), false));
            assertThat(directory.indexable(publicUser).orElseThrow().bio()).isNull();
        }
        when(privacy.settingsOf(publicUser)).thenReturn(null);
        assertThat(directory.indexable(publicUser).orElseThrow().bio()).isNull();
    }

    @Test
    void reconciliationUsesTheSamePrivacyRuleAndCurrentInternalReadDoesNotSubstituteIndexedData() {
        var publicProfile = profile(publicUser, "public fixture");
        var hiddenProfile = profile(hiddenUser, "hidden fixture");
        var ids = List.of(publicUser, hiddenUser);
        when(accounts.pageByIdAfter(null, 10)).thenReturn(List.of(account(publicUser), account(hiddenUser)));
        when(profiles.findAllById(ids)).thenReturn(List.of(publicProfile, hiddenProfile));
        when(graph.counts(publicUser)).thenReturn(SocialGraph.Counts.ZERO);
        when(graph.counts(hiddenUser)).thenReturn(SocialGraph.Counts.ZERO);
        when(privacy.settingsOf(ids)).thenReturn(Map.of(publicUser, PrivacySettings.defaults(publicUser, false),
                hiddenUser, new PrivacySettings(hiddenUser,
                        Map.of(PrivacySetting.PROFILE_BIO_VISIBILITY, PrivacyLevel.NO_ONE), Set.of(), false)));

        var page = directory.indexablePage(null, 10);
        assertThat(page.get(0).bio()).isEqualTo("public fixture");
        assertThat(page.get(1).bio()).isNull();
        // The internal live field port is used with the viewer's existing search/privacy gate; it
        // returns actual source values rather than any text left in the index.
        assertThat(directory.currentBios(ids)).containsExactlyInAnyOrderEntriesOf(
                Map.of(publicUser, "public fixture", hiddenUser, "hidden fixture"));
    }

    private static ProfileEntity profile(UUID id, String bio) {
        var entity = new ProfileEntity(id, NOW);
        entity.apply(Optional.of(bio), Optional.empty(), Optional.empty(), Optional.empty(),
                Optional.empty(), Optional.empty());
        return entity;
    }

    private static AccountDirectory.Account account(UUID userId) {
        return new AccountDirectory.Account(userId, "fixture-" + userId, "Synthetic owner",
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                "en", "Asia/Kolkata", "IN", "IN", false, false);
    }
}
