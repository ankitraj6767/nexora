package com.nexora.stories.api;

import java.util.Map;
import java.util.UUID;

/**
 * One overlay on a story.
 *
 * <p>Position is normalised to {@code 0..1} of the frame rather than stored in pixels, because the same
 * story is rendered at a phone's aspect ratio, a tablet's, and a desktop viewer's letterbox. Pixels would
 * put a mention sticker off the edge on any device that was not the one that authored it.
 *
 * @param kind    one of the values {@code stories_sticker_kind_valid} permits.
 *                {@code MUSIC_PLACEHOLDER} is exactly that — no music licensing exists, so it renders as a
 *                label and never as playable audio
 * @param payload kind-specific detail. A {@code MENTION} carries {@code userId} and {@code handle}; a
 *                {@code POLL} carries {@code question} and {@code options}; a {@code LOCATION} carries
 *                {@code name}. Deliberately open rather than a sealed hierarchy, because a sticker set is a
 *                design surface that changes more often than a schema should
 * @param poll    for a {@code POLL} sticker, the tally and the caller's own vote as this caller may see them
 *                (see {@link StoryPollResults}); {@code null} for every other kind
 */
public record StoryStickerView(
        UUID id,
        String kind,
        Map<String, Object> payload,
        double positionX,
        double positionY,
        StoryPollResults poll
) {
}
