package com.nexora.shortvideo.api;

import com.nexora.media.api.MediaView;
import com.nexora.privacy.api.Audience;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * One short video, gated for the viewer who asked.
 *
 * <h2>{@code postId} is on the record, and that is the point</h2>
 * A short video is a surface over a post ({@code V1010}'s own comment). The client uses {@code postId} for
 * comments, reactions, bookmarks, reposts and reporting — every one of which already exists on the post
 * machinery — so the immersive player adds a scroll and a watch tracker rather than a parallel social model.
 *
 * @param resumeAtMs where this viewer stopped last time, or null. Server-held rather than client-held so a
 *                   video half-watched on a phone resumes on the web
 * @param hashtags   taken from the companion post's resolved spans, so tapping one goes somewhere real
 */
public record ShortVideoView(
        UUID id,
        UUID postId,
        UUID authorId,
        String authorHandle,
        String authorDisplayName,
        UUID authorAvatarMediaId,
        boolean viewerFollowsAuthor,
        MediaView media,
        MediaView cover,
        String caption,
        List<String> hashtags,
        int durationMs,
        Audience audience,
        long viewCount,
        long completionCount,
        int reactionCount,
        int commentCount,
        String viewerReaction,
        boolean viewerBookmarked,
        Integer resumeAtMs,
        Instant createdAt
) {

    public ShortVideoView {
        hashtags = hashtags == null ? List.of() : List.copyOf(hashtags);
    }

    /** Never prints the caption. */
    @Override
    public String toString() {
        return "ShortVideoView[id=%s, post=%s, author=%s, durationMs=%d]"
                .formatted(id, postId, authorId, durationMs);
    }
}
