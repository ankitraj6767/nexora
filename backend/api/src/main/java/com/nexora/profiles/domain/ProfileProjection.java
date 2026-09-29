package com.nexora.profiles.domain;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummary;

import java.util.UUID;

/**
 * The viewer-independent inputs to a profile read: the account's identity fields and the raw
 * {@code profiles_profile} columns, exactly as stored. This is what {@link ProfileCache} holds under
 * {@code CacheNamespace.PROFILE}.
 *
 * <h2>What is deliberately not in here</h2>
 * Nothing that depends on who is asking. No privacy decision, no relationship, no pending request, no follower
 * counts, no signed image URL, no field gating. The gated fields ({@code bio}, {@code locationText},
 * {@code workplace}, {@code education}) are held raw and are withheld by {@code ProfileService} per viewer after
 * the privacy gate has run, on every read — so a cached projection can never answer "may this viewer see this".
 *
 * <p>Account fields beyond the ones a profile read needs (locale, timezone, region, country, staff) are not
 * copied: the cache should not become a second place those live.
 *
 * <p>{@code toString} is overridden: this carries a bio and a location, and neither belongs in a log line.
 *
 * @param verified {@code profiles_profile.is_verified}; false when the account has no profile row yet
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record ProfileProjection(
        UUID userId,
        String handle,
        String displayName,
        NexoraPrincipal.AccountState state,
        NexoraPrincipal.AgeBand ageBand,
        String bio,
        String pronouns,
        String locationText,
        String websiteUrl,
        String workplace,
        String education,
        UUID avatarMediaId,
        String avatarBlurhash,
        UUID coverMediaId,
        boolean verified
) {

    /** From the account and its profile row; {@code row} is null for an account that has never edited one. */
    static ProfileProjection of(AccountDirectory.Account account, ProfileEntity row) {
        return new ProfileProjection(
                account.userId(),
                account.handle(),
                account.displayName(),
                account.state(),
                account.ageBand(),
                row == null ? null : row.getBio(),
                row == null ? null : row.getPronouns(),
                row == null ? null : row.getLocationText(),
                row == null ? null : row.getWebsiteUrl(),
                row == null ? null : row.getWorkplace(),
                row == null ? null : row.getEducation(),
                row == null ? null : row.getAvatarMediaId(),
                row == null ? null : row.getAvatarBlurhash(),
                row == null ? null : row.getCoverMediaId(),
                row != null && row.isVerified());
    }

    /** The batch-hydration summary. Every field is viewer-independent once the batch gate has passed. */
    ProfileSummary toSummary() {
        return new ProfileSummary(userId, handle, displayName, avatarMediaId, verified);
    }

    @Override
    public String toString() {
        return "ProfileProjection[userId=" + userId + ", redacted]";
    }
}
