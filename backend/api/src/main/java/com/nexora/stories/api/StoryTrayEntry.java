package com.nexora.stories.api;

import java.time.Instant;
import java.util.UUID;

/**
 * One account's row in the story tray.
 *
 * <p>The tray is grouped by author, not a flat list of stories, because that is what a person is choosing
 * between: they tap a face, not a frame. Grouping server-side rather than client-side also means the
 * ordering rule — unwatched first, then most recent — is decided once instead of in each of four clients.
 *
 * <p>Carries counts and the newest timestamp, not the stories themselves. A tray with thirty authors would
 * otherwise hydrate every frame's media and signed URL for content the viewer will mostly never open, which
 * is both the largest payload on the home screen and the largest source of wasted signed-URL minting.
 * {@code GET /stories/users/{userId}} fetches one author's frames when they are actually opened.
 *
 * @param unwatchedCount how many of this author's live stories the viewer has not seen. Zero means the whole
 *                       tray row renders as watched, which is what moves it below the unwatched ones
 * @param isSelf         the viewer's own row, which the client pins first and labels "Your story"
 */
public record StoryTrayEntry(
        UUID authorId,
        String authorHandle,
        String authorDisplayName,
        UUID authorAvatarMediaId,
        int storyCount,
        int unwatchedCount,
        Instant newestAt,
        boolean isSelf
) {

    public boolean fullyWatched() {
        return unwatchedCount == 0;
    }
}
