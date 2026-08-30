package com.nexora.stories.api;

import java.util.Optional;
import java.util.UUID;

/**
 * What other modules may ask about a story.
 *
 * <p>Narrow on purpose. Two callers exist: {@code moderation} needs to know who authored a reported story
 * and to withhold it, and {@code reactions} needs to know a story exists and is still live before recording
 * a reaction against it. Neither needs the text, the media or the viewer list, so neither gets them.
 *
 * <p>Nothing outside {@code stories} queries {@code stories_*} ({@code MODULE_BOUNDARIES.md} rule 1).
 */
public interface StoryAccess {

    /**
     * A story's bare facts, or empty when it does not exist, is deleted, or has expired.
     *
     * <p>Expiry is folded into "not found" deliberately. Every caller of this port wants to know whether the
     * story is actionable now, and an expired story is not — a reaction to one would be recorded against
     * content nobody can open, and a moderation case opened on one has nothing to remove.
     */
    Optional<Summary> summary(UUID storyId);

    /**
     * Whether this viewer may see the story, using the same gate the read endpoint uses.
     *
     * <p>Exists so a reaction cannot be recorded against a story the reactor could not have seen. The
     * alternative — trusting that the client only offers the button on stories it fetched — is the shape of
     * every audience bypass.
     *
     * <p>Takes the caller's {@code NexoraPrincipal} rather than a bare user id, deliberately. A bare id would
     * have to be turned back into a principal here, and a synthesised one carries default trust, default age
     * band and no auth methods — so the age gate on a labelled story would evaluate against a fiction. Asking
     * for the real principal makes it impossible to accidentally evaluate the gate against a caller who does
     * not exist.
     */
    boolean canView(UUID storyId, com.nexora.platform.security.NexoraPrincipal viewer);

    /**
     * @param audience  the author's per-story choice, as a name so this port does not export the enum
     * @param expiresAt when it stops being readable by anyone but its author
     */
    record Summary(
            UUID storyId,
            UUID authorId,
            StoryKind kind,
            String audience,
            java.time.Instant createdAt,
            java.time.Instant expiresAt
    ) {
    }
}
