package com.nexora.identity.api;

import java.util.List;
import java.util.UUID;

/**
 * The account's reading-language preferences (V1073): which languages somebody wants to read posts in, in their
 * order of preference, and whether they want posts in other languages translated automatically.
 *
 * <p>A narrow port rather than two more fields on {@link AccountDirectory.Account}, because {@code Account} is
 * hydrated on every list surface and none of them need this. Read by {@code users} (the preferences endpoint) and
 * {@code feed} (Discover's language preference, see {@code DiscoverRanker}).
 */
public interface ContentLanguagePreferences {

    /**
     * @param contentLanguages      ISO-639-1 codes from {@link ContentLanguages#SUPPORTED}, most preferred first;
     *                              empty when the person has not said
     * @param translateAutomatically the person's choice, stored for clients. There is no server-side translation yet,
     *                              so nothing on the server changes behaviour on it
     */
    record Preferences(List<String> contentLanguages, boolean translateAutomatically) {

        public static final Preferences NONE = new Preferences(List.of(), false);

        public Preferences {
            contentLanguages = contentLanguages == null ? List.of() : List.copyOf(contentLanguages);
        }
    }

    /** {@link Preferences#NONE} for an account that does not exist. */
    Preferences of(UUID userId);

    /**
     * Partial update: a null argument leaves that value alone. An empty list clears the languages.
     *
     * @throws com.nexora.platform.error.NexoraException {@code VALIDATION_FAILED} as
     *         {@link ContentLanguages#normalise}; {@code USER_NOT_FOUND} for an unknown account
     */
    Preferences update(UUID userId, List<String> contentLanguages, Boolean translateAutomatically);
}
