package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummary;
import com.nexora.socialgraph.api.Invites;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

/**
 * What a signed-out person sees when they open somebody's invite link.
 *
 * <h2>Only what a stranger may already see</h2>
 * The profile is resolved for the <b>anonymous</b> viewer through the ordinary profile gate, so the handle and the
 * avatar appear only when the inviter's profile is visible to signed-out readers. When it is not, the preview
 * carries the display name alone: minting a link and handing it out is the inviter choosing to be named to whoever
 * holds it, and "Asha invited you" is the least an invitation can say. It never carries anything else from the
 * profile.
 *
 * <p>Every refusal is the same 404 — an unknown, revoked, expired or used-up link, and an inviter who is suspended,
 * banned, deactivated or deleted — so the response cannot tell anybody which of those it was.
 */
@Service
public class InvitePreviewService {

    private static final Logger log = LoggerFactory.getLogger(InvitePreviewService.class);

    private final Invites invites;
    private final AccountDirectory accounts;
    private final ProfileService profiles;
    private final MediaAccess media;

    public InvitePreviewService(Invites invites, AccountDirectory accounts, ProfileService profiles,
                                MediaAccess media) {
        this.invites = invites;
        this.accounts = accounts;
        this.profiles = profiles;
        this.media = media;
    }

    @Transactional(readOnly = true)
    public InvitePreview preview(String token) {
        UUID inviterId = invites.inviterFor(token)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        AccountDirectory.Account account = accounts.findById(inviterId)
                .filter(found -> found.state() == NexoraPrincipal.AccountState.ACTIVE)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        ProfileSummary summary = profiles.summariesOf(NexoraPrincipal.anonymous(), List.of(inviterId)).get(inviterId);
        if (summary == null) {
            return new InvitePreview(null, account.displayName(), null);
        }
        return new InvitePreview(summary.handle(), summary.displayName(), avatar(summary.avatarMediaId()));
    }

    /** A signing failure degrades to initials rather than failing the preview. */
    private MediaView avatar(UUID mediaId) {
        if (mediaId == null) {
            return null;
        }
        try {
            return media.renderAll(List.of(mediaId)).get(mediaId);
        } catch (RuntimeException e) {
            log.warn("Could not render an invite preview avatar: {}", e.toString());
            return null;
        }
    }

    /**
     * @param handle      null when the inviter's profile is not visible to signed-out readers
     * @param displayName always present
     * @param avatar      rendered avatar, or null when absent or not public
     */
    public record InvitePreview(String handle, String displayName, MediaView avatar) {
    }
}
