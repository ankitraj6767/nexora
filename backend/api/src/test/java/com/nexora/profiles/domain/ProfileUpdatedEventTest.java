package com.nexora.profiles.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.profiles.api.ProfileEvents;
import com.nexora.profiles.infrastructure.ProfileRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("profiles: ProfileUpdated names the changed fields and never their values")
class ProfileUpdatedEventTest {

    private static final UUID OWNER = Uuid7.generate();

    private final ProfileRepository profiles = Mockito.mock(ProfileRepository.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
    private final ProfileService service = new ProfileService(profiles, accounts, privacy, socialGraph,
            Mockito.mock(com.nexora.media.api.MediaAccess.class),
            Clock.fixed(PropertiesFixture.fixedNow(), ZoneOffset.UTC), events);

    @BeforeEach
    void setUp() {
        when(accounts.findById(OWNER)).thenReturn(Optional.of(account("Asha")));
        when(accounts.changeDisplayName(any(), anyString())).thenReturn(account("Asha Rao"));
        when(privacy.canViewProfile(any(), any())).thenReturn(PrivacyDecision.allow());
        when(privacy.relationshipFor(any(), any())).thenReturn(Relationship.ownAccount(OWNER));
        when(privacy.settingsOf(OWNER)).thenReturn(PrivacySettings.defaults(OWNER, false));
        when(socialGraph.counts(OWNER)).thenReturn(new SocialGraph.Counts(0, 0, 0));
        ProfileEntity existing = new ProfileEntity(OWNER, Instant.parse("2026-01-01T00:00:00Z"));
        existing.apply(Optional.of("old bio"), Optional.of("she/her"), Optional.empty(), Optional.empty(),
                Optional.empty(), Optional.empty());
        when(profiles.findById(OWNER)).thenReturn(Optional.of(existing));
    }

    @Test
    @DisplayName("changedFields compares before and after and keeps the documented order")
    void changedFieldsOrder() {
        UUID avatar = UUID.randomUUID();
        ProfileService.FieldSnapshot before =
                new ProfileService.FieldSnapshot("b", "p", null, null, null, null, null, null);
        ProfileService.FieldSnapshot after =
                new ProfileService.FieldSnapshot("b2", "p", "Pune", null, null, null, avatar, null);
        assertThat(ProfileService.changedFields(before, after, true))
                .containsExactly("displayName", "bio", "location", "avatar");
        assertThat(ProfileService.changedFields(before, before, false)).isEmpty();
        assertThat(before.toString()).doesNotContain("b").contains("redacted");
    }

    @Test
    @DisplayName("an edit publishes the field names in the edit's transaction; the payload holds no value")
    void publishesNamesOnly() throws Exception {
        service.update(principal(), Optional.of("Asha Rao"), Optional.of("new bio"), Optional.of("she/her"),
                Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP);

        ArgumentCaptor<DomainEvent> captor = ArgumentCaptor.forClass(DomainEvent.class);
        verify(events).publish(captor.capture());
        ProfileEvents.ProfileUpdated event = (ProfileEvents.ProfileUpdated) captor.getValue();
        assertThat(event.eventType()).isEqualTo(ProfileEvents.ProfileUpdated.TYPE);
        assertThat(event.userId()).isEqualTo(OWNER);
        // Pronouns were re-sent unchanged, so they are not reported.
        assertThat(event.changedFields()).containsExactly("displayName", "bio");

        String payload = new ObjectMapper().findAndRegisterModules().writeValueAsString(event);
        assertThat(payload).doesNotContain("new bio", "old bio", "Asha", "she/her");
    }

    @Test
    @DisplayName("a PATCH that changes nothing publishes nothing")
    void noChangeNoEvent() {
        service.update(principal(), Optional.empty(), Optional.of("old bio"), Optional.of("she/her"),
                Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP);

        verify(events, never()).publish(any());
    }

    @Test
    @DisplayName("searchable fields are the ones people-search indexes")
    void searchableFields() {
        assertThat(ProfileEvents.ProfileUpdated.SEARCHABLE_FIELDS).containsExactlyInAnyOrder("displayName", "bio");
        assertThat(ProfileEvents.ProfileUpdated.of(OWNER, null, Instant.EPOCH).changedFields()).isEqualTo(List.of());
    }

    private static AccountDirectory.Account account(String displayName) {
        return new AccountDirectory.Account(OWNER, "asha", displayName, NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", "IN", false, false);
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(OWNER, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
