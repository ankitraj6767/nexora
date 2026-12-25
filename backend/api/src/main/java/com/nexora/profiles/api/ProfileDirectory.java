package com.nexora.profiles.api;

import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The indexable view of a profile, for the search index and nothing else.
 *
 * <h2>Why this is separate from {@link ProfileView}</h2>
 * {@code ProfileView} is "a profile as one particular viewer may see it" — every field on it has already
 * passed that viewer's privacy checks, and several are null <em>because</em> they were withheld. It is the
 * wrong type for indexing twice over: there is no viewer to gate against, and a view assembled for one
 * viewer would index whatever that viewer happened to be allowed to see.
 *
 * <p>Handle and display name can be indexed, and bio only when the profile, searchability and bio
 * settings all allow everyone. A non-public field must not influence global query matches or ranking,
 * even when its eventual viewer-specific projection would omit it. Location, workplace and education
 * remain absent by construction.
 *
 * <h2>Discoverability is not decided here</h2>
 * Whether an account may be <em>found</em> is the {@code DISCOVERABLE_BY_SEARCH} setting, and it is applied
 * at query time by the privacy gate, not at index time. Indexing only discoverable accounts would look
 * equivalent and is not: a person who turns the setting on would stay unfindable until something re-indexed
 * them, and a person who turns it off would stay findable until the same happened. Setting changes have to
 * take effect on the next query.
 */
public interface ProfileDirectory {

    /** One account's indexable fields. Empty when the account does not exist. */
    Optional<Indexable> indexable(UUID userId);

    /**
     * A page of accounts for the reconciliation loop, ordered by id.
     *
     * <p>Keyset rather than offset, because this walks the whole table repeatedly and an offset scan would
     * make the last page cost the most. Ids are UUIDv7, so ordering by id is close enough to registration
     * order that a newly created account is reached in the first pass after it appears rather than the last.
     *
     * @param afterId exclusive lower bound, or null to start
     */
    List<Indexable> indexablePage(UUID afterId, int limit);

    /**
     * Current bios for a bounded candidate page; missing or blank bios are absent. This is internal
     * source data, not a viewer projection: callers must check current field visibility before exposing
     * the value, and never use a stale index body as the matching or display authority.
     */
    Map<UUID, String> currentBios(Collection<UUID> userIds);

    /** A bio may participate in global matching only when every relevant setting permits everyone. */
    static boolean publicBioSearchable(PrivacySettings settings) {
        return settings != null
                && settings.level(PrivacySetting.PROFILE_VISIBILITY) == PrivacyLevel.EVERYONE
                && settings.level(PrivacySetting.PROFILE_SEARCHABILITY) == PrivacyLevel.EVERYONE
                && settings.level(PrivacySetting.PROFILE_BIO_VISIBILITY) == PrivacyLevel.EVERYONE;
    }

    /**
     * @param displayName may be null for an account that has not set one
     * @param bio         current public-searchable bio, or null when empty or any relevant privacy
     *                    setting restricts it. Restricted bios are never indexed
     * @param popularity  follower count, used only as a tie-breaker between equally relevant matches
     * @param verified    {@code profiles_profile.is_verified}, for the people-search {@code verified} filter and
     *                    the badge on a search row
     * @param professionalKind {@code CREATOR}, {@code BUSINESS}, or null for a personal account — see
     *                    {@code AccountDirectory#professionalKinds}. Drives creator search
     */
    record Indexable(
            UUID userId,
            String handle,
            String displayName,
            String bio,
            String language,
            long popularity,
            Instant joinedAt,
            boolean verified,
            String professionalKind
    ) {
        /** Never prints the bio: it is user content and this can reach a log line. */
        @Override
        public String toString() {
            return "Indexable[userId=%s, handle=%s]".formatted(userId, handle);
        }
    }
}
