package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummary;
import com.nexora.socialgraph.api.Invites;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** The signed-out landing card for an invite link. */
@DisplayName("invite preview")
class InvitePreviewServiceTest {

    private static final String TOKEN = "AAAAAAAAAAAAAAAAAAAAAA";
    private static final UUID INVITER = UUID.fromString("00000000-0000-7000-8000-000000000001");
    private static final UUID AVATAR = UUID.fromString("00000000-0000-7000-8000-00000000000f");

    private final Invites invites = mock(Invites.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final ProfileService profiles = mock(ProfileService.class);
    private final MediaAccess media = mock(MediaAccess.class);
    private final InvitePreviewService previews = new InvitePreviewService(invites, accounts, profiles, media);

    @Test
    @DisplayName("a link that is not live is a 404 and touches no profile")
    void deadLink() {
        when(invites.inviterFor(TOKEN)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> previews.preview(TOKEN)).isInstanceOf(NexoraException.class);
        verify(accounts, never()).findById(any());
    }

    @ParameterizedTest
    @EnumSource(value = NexoraPrincipal.AccountState.class, names = "ACTIVE", mode = EnumSource.Mode.EXCLUDE)
    @DisplayName("an inviter who is not active is the same 404")
    void inactiveInviter(NexoraPrincipal.AccountState state) {
        inviter(state);

        assertThatThrownBy(() -> previews.preview(TOKEN)).isInstanceOf(NexoraException.class);
        verify(profiles, never()).summariesOf(any(), any());
    }

    @Test
    @DisplayName("a public profile shows handle, display name and avatar, resolved for the anonymous viewer")
    void publicProfile() {
        inviter(NexoraPrincipal.AccountState.ACTIVE);
        when(profiles.summariesOf(any(), any())).thenReturn(Map.of(INVITER,
                new ProfileSummary(INVITER, "asha", "Asha", AVATAR, false)));
        MediaView avatar = mock(MediaView.class);
        when(media.renderAll(List.of(AVATAR))).thenReturn(Map.of(AVATAR, avatar));

        InvitePreviewService.InvitePreview preview = previews.preview(TOKEN);

        assertThat(preview.handle()).isEqualTo("asha");
        assertThat(preview.displayName()).isEqualTo("Asha");
        assertThat(preview.avatar()).isSameAs(avatar);
        verify(profiles).summariesOf(org.mockito.ArgumentMatchers.argThat(NexoraPrincipal::isAnonymous), any());
    }

    @Test
    @DisplayName("a profile hidden from signed-out readers shows the display name only")
    void hiddenProfile() {
        inviter(NexoraPrincipal.AccountState.ACTIVE);
        when(profiles.summariesOf(any(), any())).thenReturn(Map.of());

        InvitePreviewService.InvitePreview preview = previews.preview(TOKEN);

        assertThat(preview.handle()).isNull();
        assertThat(preview.avatar()).isNull();
        assertThat(preview.displayName()).isEqualTo("Asha");
        verify(media, never()).renderAll(any());
    }

    private void inviter(NexoraPrincipal.AccountState state) {
        when(invites.inviterFor(TOKEN)).thenReturn(Optional.of(INVITER));
        AccountDirectory.Account account = mock(AccountDirectory.Account.class);
        when(account.state()).thenReturn(state);
        when(account.displayName()).thenReturn("Asha");
        when(accounts.findById(INVITER)).thenReturn(Optional.of(account));
    }
}
