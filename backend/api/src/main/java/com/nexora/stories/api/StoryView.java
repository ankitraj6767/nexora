package com.nexora.stories.api;

import com.nexora.media.api.MediaView;
import com.nexora.privacy.api.Audience;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * One story, already gated for the viewer who asked.
 *
 * <h2>{@code viewCount} and {@code viewers} are not the same disclosure</h2>
 * The count is on this record and is only ever populated for the author — {@code null} for everybody else.
 * The viewer <em>list</em> is not on this record at all: it is a separate endpoint under a separate
 * permission ({@code posts:story:viewers:read:own}), so a projection cannot accidentally include it by
 * being reused on a surface that shows somebody else's story.
 *
 * <p>That split is deliberate and is the shape the product needs: knowing who watched is one of the most
 * sensitive things a social product records, because it reveals the watcher's attention rather than the
 * author's content.
 *
 * @param viewerHasViewed whether the caller has already watched this. Drives the unwatched ring in the tray,
 *                        and is the caller's own fact, so it is disclosed to them and to nobody else
 * @param viewCount       how many accounts watched it, or {@code null} when the caller is not the author
 * @param reactionCount   how many accounts reacted. Shown to <em>everybody</em>, unlike {@code viewCount},
 *                        and the difference is the point: a view is passive and reveals the watcher's
 *                        attention, whereas reacting is a deliberate, public act. Read from the story's
 *                        denormalised column rather than by summing counter shards per frame
 * @param viewerReaction  the caller's own reaction key, or {@code null} when they have not reacted. Their own
 *                        fact, like {@code viewerHasViewed}; the <em>list</em> of who reacted is a separate
 *                        endpoint, as the viewer list is
 * @param expiresAt       absolute, so a client's countdown does not depend on knowing the configured TTL
 * @param archivedAt      set once the author-only window has closed and the media has been archived
 */
public record StoryView(
        UUID id,
        UUID authorId,
        String authorHandle,
        String authorDisplayName,
        UUID authorAvatarMediaId,
        StoryKind kind,
        MediaView media,
        String textBody,
        String background,
        Audience audience,
        List<StoryStickerView> stickers,
        boolean viewerHasViewed,
        Integer viewCount,
        int reactionCount,
        String viewerReaction,
        Instant createdAt,
        Instant expiresAt,
        Instant archivedAt
) {

    public StoryView {
        stickers = stickers == null ? List.of() : List.copyOf(stickers);
    }

    /** Never prints the story's text or the author's name. */
    @Override
    public String toString() {
        return "StoryView[id=%s, author=%s, kind=%s, expiresAt=%s]"
                .formatted(id, authorId, kind, expiresAt);
    }
}
