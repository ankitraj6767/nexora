package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.profiles.api.ProfileView;
import com.nexora.profiles.infrastructure.ProfileRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The two additions to the own-profile surface: {@code displayName} on {@code PATCH /users/me/profile}, and
 * {@code canSchedulePosts} on a self-read.
 *
 * <p>The name's own rules are {@code DisplayNameValidationTest}'s; this pins the wiring — that the profile edit goes
 * through identity rather than keeping a copy, and that a refused name refuses the whole edit.
 */
class ProfileDisplayNameAndSchedulingTest {

    private static final UUID OWNER = Uuid7.generate();

    private final ProfileRepository profiles = Mockito.mock(ProfileRepository.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final ProfileService service = new ProfileService(profiles, accounts, privacy, socialGraph,
            Mockito.mock(com.nexora.media.api.MediaAccess.class),
            Clock.fixed(PropertiesFixture.fixedNow(), ZoneOffset.UTC));

    @BeforeEach
    void setUp() {
        when(accounts.findById(OWNER)).thenReturn(Optional.of(account("Asha")));
        when(privacy.canViewProfile(any(), any())).thenReturn(PrivacyDecision.allow());
        when(privacy.relationshipFor(any(), any())).thenReturn(Relationship.ownAccount(OWNER));
        when(privacy.settingsOf(OWNER)).thenReturn(PrivacySettings.defaults(OWNER, false));
        when(socialGraph.counts(OWNER)).thenReturn(new SocialGraph.Counts(0, 0, 0));
        when(profiles.findById(OWNER)).thenReturn(Optional.empty());
    }

    @Test
    @DisplayName("a present displayName is changed through identity, before the profile row is written")
    void displayNameGoesThroughIdentity() {
        service.update(principal(Set.of()), Optional.of("  Asha Rao "), Optional.of("bio"), Optional.empty(),
                Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP);

        // Passed raw: stripping and validation are identity's, so there is one implementation of them.
        verify(accounts).changeDisplayName(OWNER, "  Asha Rao ");
        verify(profiles).save(any());
    }

    @Test
    @DisplayName("an absent displayName leaves identity untouched")
    void absentDisplayNameIsLeftAlone() {
        service.update(principal(Set.of()), Optional.empty(), Optional.of("bio"), Optional.empty(),
                Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP);

        verify(accounts, never()).changeDisplayName(any(), anyString());
    }

    @Test
    @DisplayName("a refused name refuses the whole edit: the bio in the same request is not saved")
    void refusedNameRefusesTheEdit() {
        when(accounts.changeDisplayName(any(), anyString()))
                .thenThrow(NexoraException.validation("displayName", "BLANK", "Enter a name."));

        assertThatThrownBy(() -> service.update(principal(Set.of()), Optional.of("   "), Optional.of("new bio"),
                Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP))
                .isInstanceOf(NexoraException.class);
        verify(profiles, never()).save(any());
    }

    @Test
    @DisplayName("canSchedulePosts on a self-read reflects the principal's scheduling permission")
    void canSchedulePostsOnSelf() {
        ProfileView creator = service.own(principal(Set.of(Permission.POSTS_SCHEDULE_WRITE_OWN)));
        ProfileView user = service.own(principal(Set.of(Permission.POSTS_POST_CREATE)));

        assertThat(creator.canSchedulePosts()).isTrue();
        assertThat(user.canSchedulePosts()).isFalse();
    }

    @Test
    @DisplayName("canSchedulePosts is null — absent from the JSON — on anybody else's profile")
    void canSchedulePostsIsSelfOnly() {
        // Null rather than false: "false" on a stranger's profile would still tell the reader they are not a creator.
        NexoraPrincipal creator = principal(Set.of(Permission.POSTS_SCHEDULE_WRITE_OWN));

        assertThat(ProfileService.canSchedulePosts(creator, false)).isNull();
        assertThat(ProfileService.canSchedulePosts(creator, true)).isTrue();
    }

    // ------------------------------------------------------------------ fixtures

    private static AccountDirectory.Account account(String displayName) {
        return new AccountDirectory.Account(OWNER, "asha", displayName, NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", "IN", false, false);
    }

    private static NexoraPrincipal principal(Set<String> permissions) {
        return new NexoraPrincipal(OWNER, Uuid7.generate(), Set.of(), permissions,
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
