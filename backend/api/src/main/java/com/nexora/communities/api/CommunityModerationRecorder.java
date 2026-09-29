package com.nexora.communities.api;

import java.util.UUID;

/**
 * Lets another module write to a community's moderation log.
 *
 * <p>The log is the shared record co-moderators read to avoid duplicating each other's work, so a moderator action
 * that happens to be implemented outside {@code communities} — pinning a post is one, because pins are about posts
 * and {@code communities} must not import {@code posts} — still has to land in it. Same shape and the same
 * reasoning as {@link CommunityAccess#adjustPostCount}: a narrow write on the port rather than a reverse dependency.
 *
 * <p>A closed set of actions rather than a string, so the log cannot accumulate spellings nobody renders.
 * The caller is responsible for having already established that {@code actorId} moderates the community.
 */
public interface CommunityModerationRecorder {

    /** Moderator actions on a community's posts that are performed by {@code posts}. */
    enum PostAction {
        POST_PINNED,
        POST_UNPINNED,
        /** A moderator removed a published post from the community (V1078). */
        POST_REMOVED
    }

    /** Appends one entry with no note, in the caller's transaction. */
    default void recordPostAction(UUID communityId, UUID actorId, PostAction action, UUID postId) {
        recordPostAction(communityId, actorId, action, postId, null);
    }

    /**
     * Appends one entry, in the caller's transaction.
     *
     * @param reason the moderator's note for co-moderators, or null. Stored in the log's {@code reason}, which is never
     *               shown to the post's author; truncated to the column
     */
    void recordPostAction(UUID communityId, UUID actorId, PostAction action, UUID postId, String reason);
}
