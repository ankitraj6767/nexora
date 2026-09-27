package com.nexora.profiles.api;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * An account's chosen interests, for the modules that personalise by them.
 *
 * <p>Read-only: interests are chosen by the account through {@code PUT /api/v1/users/me/interests}, and a module
 * that could write here could decide what somebody is interested in on their behalf.
 */
public interface InterestProfile {

    /**
     * The hashtags an account's chosen interests are defined to cover — the only way an interest reaches the
     * feed, because posts carry hashtags and no topic classification. One query.
     *
     * @return lower-cased tags without {@code #}; empty for an account with no interests
     */
    Set<String> impliedHashtags(UUID userId);

    /** The keys of the account's chosen interests. */
    Set<String> chosenTopicKeys(UUID userId);

    /** The active vocabulary, in display order, each with the hashtags it covers. */
    List<Topic> vocabulary();

    /**
     * @param hashtags what this interest is defined to cover. A curated mapping, maintained with the vocabulary;
     *                 empty for a topic no hashtag describes well
     */
    record Topic(UUID id, String key, String category, int sortOrder, Set<String> hashtags) {
    }
}
