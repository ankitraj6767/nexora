package com.nexora.stories.api;

import com.nexora.media.api.MediaView;
import com.nexora.privacy.api.Audience;

import java.time.Instant;
import java.util.UUID;

/**
 * One highlight on a profile row, already gated for the viewer who asked.
 *
 * <p>{@code storyCount} is the number of stories <em>this viewer</em> will see when they open it, not the number
 * the highlight holds — the difference would disclose that the owner has stories kept from this viewer. For the
 * owner the two are the same number.
 *
 * @param audience who the owner shared it with. Owner only, {@code null} for everybody else: the audience is the
 *                 owner's decision about the viewer, and telling a viewer "you are in my close friends" is a
 *                 disclosure the owner did not make
 * @param cover    the frame drawn in the ring, or {@code null} when no visible story can supply one
 */
public record StoryHighlightView(
        UUID id,
        UUID ownerId,
        String title,
        int position,
        Audience audience,
        int storyCount,
        Cover cover,
        Instant createdAt,
        Instant updatedAt
) {

    /**
     * The cover frame. For a photo story, its image; for a video, its poster where one exists; for a text story,
     * its background token so the ring can be drawn in the story's colour.
     */
    public record Cover(
            UUID storyId,
            StoryKind kind,
            MediaView media,
            String background
    ) {
    }

    /** Never prints the title. */
    @Override
    public String toString() {
        return "StoryHighlightView[id=%s, owner=%s, position=%d, storyCount=%d]"
                .formatted(id, ownerId, position, storyCount);
    }
}
