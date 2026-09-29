package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.BirthDates;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.profiles.api.ProfileEvents;
import com.nexora.profiles.api.ProfileView;
import com.nexora.profiles.domain.ProfileLinkRules.LinkInput;
import com.nexora.profiles.infrastructure.ProfileLinkRepository;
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
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("profiles: editing links keeps websiteUrl working for older clients")
class ProfileLinksUpdateTest {

    private static final UUID OWNER = Uuid7.generate();

    private final ProfileRepository profiles = Mockito.mock(ProfileRepository.class);
    private final ProfileLinkRepository linkRepository = Mockito.mock(ProfileLinkRepository.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
    private final BirthDates birthDates = userId -> Optional.of(LocalDate.of(1990, 7, 4));
    private final ProfileService service = new ProfileService(profiles, accounts, privacy, socialGraph,
            Mockito.mock(com.nexora.media.api.MediaAccess.class),
            Clock.fixed(PropertiesFixture.fixedNow(), ZoneOffset.UTC), events, ProfileCache.uncached(),
            linkRepository, birthDates);

    /** The link table, in memory. */
    private final List<ProfileLinkEntity> stored = new ArrayList<>();
    private ProfileEntity row;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        when(accounts.findById(OWNER)).thenReturn(Optional.of(account()));
        when(privacy.canViewProfile(any(), any())).thenReturn(PrivacyDecision.allow());
        when(privacy.relationshipFor(any(), any())).thenReturn(Relationship.ownAccount(OWNER));
        when(privacy.settingsOf(OWNER)).thenReturn(PrivacySettings.defaults(OWNER, false));
        when(socialGraph.counts(OWNER)).thenReturn(new SocialGraph.Counts(0, 0, 0));
        row = new ProfileEntity(OWNER, Instant.parse("2026-01-01T00:00:00Z"));
        when(profiles.findById(OWNER)).thenAnswer(invocation -> Optional.of(row));
        when(linkRepository.findByUserIdOrderBySortOrderAsc(OWNER)).thenAnswer(invocation -> stored.stream()
                .sorted(Comparator.comparingInt(ProfileLinkEntity::getSortOrder)).toList());
        doAnswer(invocation -> {
            int n = stored.size();
            stored.clear();
            return n;
        }).when(linkRepository).deleteAllOfUser(OWNER);
        doAnswer(invocation -> {
            stored.addAll((List<ProfileLinkEntity>) invocation.getArgument(0));
            return invocation.getArgument(0);
        }).when(linkRepository).saveAll(any());
    }

    private ProfileView edit(Optional<String> website, Optional<List<LinkInput>> links, Optional<Boolean> year) {
        return service.update(principal(), Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                website, Optional.empty(), Optional.empty(), ProfileService.ImageChange.KEEP,
                ProfileService.ImageChange.KEEP, links, year);
    }

    @Test
    @DisplayName("links replace the list, and the first is mirrored into websiteUrl")
    void linksMirrorFirst() {
        ProfileView view = edit(Optional.of("https://ignored.example"), Optional.of(List.of(
                new LinkInput("https://shop.example", "Shop"), new LinkInput("https://blog.example", null))),
                Optional.empty());

        assertThat(view.links()).containsExactly(new ProfileView.Link("https://shop.example", "Shop"),
                new ProfileView.Link("https://blog.example", null));
        assertThat(row.getWebsiteUrl()).isEqualTo("https://shop.example");
        assertThat(stored).extracting(ProfileLinkEntity::getSortOrder).containsExactly(0, 1);

        ArgumentCaptor<DomainEvent> captor = ArgumentCaptor.forClass(DomainEvent.class);
        verify(events).publish(captor.capture());
        assertThat(((ProfileEvents.ProfileUpdated) captor.getValue()).changedFields())
                .containsExactly("website", "links");
    }

    @Test
    @DisplayName("an older client's websiteUrl edits the first link and keeps the rest")
    void legacyWebsiteEditsFirstLink() {
        edit(Optional.empty(), Optional.of(List.of(new LinkInput("https://one.example", "One"),
                new LinkInput("https://two.example", "Two"))), Optional.empty());

        ProfileView view = edit(Optional.of("https://new.example"), Optional.empty(), Optional.empty());

        assertThat(view.websiteUrl()).isEqualTo("https://new.example");
        assertThat(view.links()).containsExactly(new ProfileView.Link("https://new.example", null),
                new ProfileView.Link("https://two.example", "Two"));
    }

    @Test
    @DisplayName("re-sending the stored websiteUrl is a no-op, even a legacy value the URL rule would refuse")
    void legacyUnchangedValueIsNotRevalidated() {
        row.apply(Optional.empty(), Optional.empty(), Optional.empty(), Optional.of("example.com"),
                Optional.empty(), Optional.empty());

        ProfileView view = edit(Optional.of("example.com"), Optional.empty(), Optional.empty());

        assertThat(view.websiteUrl()).isEqualTo("example.com");
        verify(linkRepository, never()).deleteAllOfUser(any());
        verify(events, never()).publish(any());
    }

    @Test
    @DisplayName("a new invalid websiteUrl is refused on that field")
    void invalidWebsiteRefused() {
        assertThatThrownBy(() -> edit(Optional.of("javascript:alert(1)"), Optional.empty(), Optional.empty()))
                .isInstanceOf(NexoraException.class)
                .satisfies(e -> assertThat(((NexoraException) e).details().get(0).field()).isEqualTo("websiteUrl"));
        verify(profiles, never()).save(any());
    }

    @Test
    @DisplayName("an invalid link refuses the whole PATCH before anything is written")
    void invalidLinkWritesNothing() {
        assertThatThrownBy(() -> edit(Optional.empty(), Optional.of(List.of(new LinkInput("ftp://x.example", null))),
                Optional.of(true)))
                .isInstanceOf(NexoraException.class);
        verify(profiles, never()).save(any());
        verify(linkRepository, never()).deleteAllOfUser(any());
    }

    @Test
    @DisplayName("an empty list clears the links and the mirror")
    void emptyClears() {
        edit(Optional.empty(), Optional.of(List.of(new LinkInput("https://one.example", null))), Optional.empty());
        ProfileView view = edit(Optional.empty(), Optional.of(List.of()), Optional.empty());
        assertThat(view.links()).isEmpty();
        assertThat(view.websiteUrl()).isNull();
    }

    @Test
    @DisplayName("showBirthYear is stored and reported back to the owner, with their full birthday")
    void showBirthYear() {
        ProfileView view = edit(Optional.empty(), Optional.empty(), Optional.of(true));
        assertThat(row.isShowBirthYear()).isTrue();
        assertThat(view.showBirthYear()).isTrue();
        assertThat(view.birthday()).isEqualTo(new ProfileView.Birthday(7, 4, 1990));
    }

    private static AccountDirectory.Account account() {
        return new AccountDirectory.Account(OWNER, "asha", "Asha", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", "IN", false, false);
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(OWNER, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
