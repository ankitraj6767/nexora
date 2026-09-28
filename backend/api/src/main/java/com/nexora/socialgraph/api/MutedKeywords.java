package com.nexora.socialgraph.api;

import java.util.UUID;

/**
 * An account's active keyword mutes, compiled for one surface.
 *
 * <p>The consumers — comment threads, notifications, and {@code posts.api.MutedKeywordFilter} — ask here rather than
 * reading {@code socialgraph_mute}, and all of them match through the same {@link MutedKeywordMatcher}, so "is this
 * muted" has one answer everywhere.
 *
 * <p>A keyword mute shapes what its owner sees and is told. It never removes content, never reaches the author, and
 * is invisible to everybody else.
 */
public interface MutedKeywords {

    /**
     * Where a mute applies. {@code socialgraph_mute.scope} is {@code ALL}, {@code FEED} or {@code NOTIFICATIONS};
     * {@code ALL} applies to both surfaces here, {@code FEED} to {@link #CONTENT}, {@code NOTIFICATIONS} to
     * {@link #NOTIFICATIONS}.
     */
    enum Surface {
        /** Reading surfaces: the feed and comment threads. */
        CONTENT,
        /** What the account is told about: in-app notifications (and therefore push and email). */
        NOTIFICATIONS
    }

    /**
     * The matcher for this account on this surface; {@link MutedKeywordMatcher#NONE} when there are no active
     * mutes, or for an anonymous viewer ({@code userId == null}). Expired mutes never apply.
     *
     * <p>One indexed read per call, capped at {@link MutedKeywordMatcher#MAX_KEYWORDS}. Call it once per request
     * or per recipient and reuse the matcher across the items being checked.
     */
    MutedKeywordMatcher matcherFor(UUID userId, Surface surface);
}
