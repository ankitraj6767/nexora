package com.nexora.search.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.PostAccess;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.search.api.SearchResults;
import com.nexora.search.infrastructure.QueryLogRepository;
import com.nexora.search.infrastructure.RecentQueryRepository;
import com.nexora.search.infrastructure.SearchDocumentRepository;
import com.nexora.search.infrastructure.TrendingRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@DisplayName("people search cannot reveal restricted or stale bio words")
class SearchPeopleBioPrivacyTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    private final UUID publicUser = UUID.randomUUID();
    private final UUID hidden = UUID.randomUUID();
    private final UUID changed = UUID.randomUUID();
    private final UUID renamed = UUID.randomUUID();
    private final UUID viewerId = UUID.randomUUID();

    private final SearchDocumentRepository documents = mock(SearchDocumentRepository.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
    private final SocialGraph socialGraph = mock(SocialGraph.class);
    private final ProfileDirectory profiles = mock(ProfileDirectory.class);
    private final SearchService search = new SearchService(documents, mock(RecentQueryRepository.class),
            mock(QueryLogRepository.class), mock(TrendingRepository.class), privacy, new VisibilityEvaluator(),
            accounts, socialGraph, mock(ContentSafety.class), mock(PostAccess.class), profiles,
            mock(RateLimiter.class), Clock.fixed(NOW, ZoneOffset.UTC), PropertiesFixture.defaults(),
            mock(SignedCursor.class));

    private final Set<UUID> ids = Set.of(publicUser, hidden, changed, renamed);
    private final List<SearchDocumentEntity> rows = List.of(
            index(publicUser, "fixture-public", "Public name", "fixture words"),
            index(hidden, "fixture-hidden", "Hidden name", "fixture private words"),
            index(changed, "fixture-changed", "Changed name", "fixture old words"),
            index(renamed, "fixture-renamed", "Old name", "fixture bio"));

    @BeforeEach
    void fixture() {
        when(documents.searchUsers(anyString(), anyString(), any(), anyBoolean(), anyString(), anyInt()))
                .thenReturn(rows);
        when(documents.suggestHandles(anyString(), any(), anyInt())).thenReturn(rows);
        when(accounts.findAllById(ids)).thenReturn(List.of(
                account(publicUser, "fixture-public", "Public name"),
                account(hidden, "fixture-hidden", "Hidden name"),
                account(changed, "fixture-changed", "Changed name"),
                account(renamed, "fixture-renamed", "New name")));
        when(profiles.currentBios(ids)).thenReturn(Map.of(publicUser, "fixture words", hidden,
                "fixture private words", changed, "replacement bio", renamed, "fixture bio"));
        when(privacy.settingsOf(ids)).thenReturn(settings(PrivacyLevel.NO_ONE, PrivacyLevel.EVERYONE));
        when(socialGraph.relationships(null, ids)).thenReturn(Map.of(publicUser, Relationship.anonymous(publicUser),
                hidden, Relationship.anonymous(hidden), changed, Relationship.anonymous(changed),
                renamed, Relationship.anonymous(renamed)));
    }

    @Test
    void onlyCurrentPublicBioCanCauseGlobalTextMatch() {
        assertThat(search.searchUsers(NexoraPrincipal.anonymous(), "fixture", 10).results())
                .extracting(SearchResults.Hit::id).containsExactly(publicUser);
        when(privacy.settingsOf(ids)).thenReturn(settings(PrivacyLevel.NO_ONE, PrivacyLevel.FRIENDS));

        assertThat(search.searchUsers(NexoraPrincipal.anonymous(), "fixture", 10).results()).isEmpty();
    }

    @Test
    void handleOnlyLookupStillWorksWithPrivateAndEditedBioButNeverShowsWithheldOrStaleText() {
        var hits = search.suggestUsers(NexoraPrincipal.anonymous(), "fixture", 10).results();

        assertThat(hits).extracting(SearchResults.Hit::id).containsExactly(publicUser, hidden, changed);
        assertThat(hits).extracting(SearchResults.Hit::snippet)
                .containsExactly("fixture words", null, "replacement bio");
    }

    @Test
    void allowedFriendReceivesCurrentBioOnIdentityOnlyLookupButHiddenBioDoesNotCauseGlobalMatch() {
        var viewer = new NexoraPrincipal(viewerId, UUID.randomUUID(), Set.of(Role.USER), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        when(privacy.settingsOf(ids)).thenReturn(settings(PrivacyLevel.FRIENDS, PrivacyLevel.EVERYONE));
        when(socialGraph.relationships(viewerId, ids)).thenReturn(Map.of(
                publicUser, Relationship.none(viewerId, publicUser),
                hidden, new Relationship(viewerId, hidden, false, false, false, false, true, false, false, false, 0),
                changed, Relationship.none(viewerId, changed), renamed, Relationship.none(viewerId, renamed)));

        var hits = search.suggestUsers(viewer, "fixture", 10).results();
        assertThat(hits).extracting(SearchResults.Hit::id).containsExactly(publicUser, hidden, changed);
        assertThat(hits.get(1).snippet()).isEqualTo("fixture private words");

        assertThat(search.searchUsers(viewer, "fixture", 10).results())
                .extracting(SearchResults.Hit::id).containsExactly(publicUser);
    }

    private Map<UUID, PrivacySettings> settings(PrivacyLevel hiddenLevel, PrivacyLevel publicLevel) {
        return Map.of(
                publicUser, bioLevel(publicUser, publicLevel),
                hidden, bioLevel(hidden, hiddenLevel),
                changed, PrivacySettings.defaults(changed, false),
                renamed, PrivacySettings.defaults(renamed, false));
    }

    private static PrivacySettings bioLevel(UUID id, PrivacyLevel level) {
        return new PrivacySettings(id, Map.of(PrivacySetting.PROFILE_BIO_VISIBILITY, level), Set.of(), false);
    }

    private static SearchDocumentEntity index(UUID id, String handle, String title, String bio) {
        return SearchDocumentEntity.forUser(id, handle, title, bio, "en", 0, NOW, NOW);
    }

    private static AccountDirectory.Account account(UUID id, String handle, String name) {
        return new AccountDirectory.Account(id, handle, name, NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", "IN", false, false);
    }
}
