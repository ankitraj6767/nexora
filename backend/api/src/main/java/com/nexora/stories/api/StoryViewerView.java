package com.nexora.stories.api;

import java.time.Instant;
import java.util.UUID;

/**
 * One person who watched a story, shown only to its author.
 *
 * <p>Handle and display name only. Not because a richer row would be hard, but because the author asked
 * "who watched", not "tell me about these people" — and a viewer list that carried follower counts and bios
 * would turn an incidental disclosure (I watched your story) into a profile surface the watcher never opted
 * into.
 *
 * @param completed whether they watched to the end. A real distinction for the author and a cheap one to
 *                  record; a skip after 300 ms is not the same signal as a full watch
 */
public record StoryViewerView(
        UUID userId,
        String handle,
        String displayName,
        UUID avatarMediaId,
        boolean completed,
        Instant viewedAt
) {
}
