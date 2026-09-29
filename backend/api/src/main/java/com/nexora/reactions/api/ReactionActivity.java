package com.nexora.reactions.api;

import java.time.LocalDate;
import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/**
 * Reactions on a set of posts, counted per UTC day. For an author's own engagement chart
 * ({@code GET /creators/me/engagement/series}) and nothing else.
 *
 * <p>An aggregate only: nothing here names a reactor or a reaction type. It authorizes nothing either — the caller
 * passes the post ids and must already know they are its own viewer's posts ({@code creators} gets them from
 * {@code posts.api.CreatorContent} for the session's account, never from a request).
 *
 * <p>Counted from the live rows in {@code reactions_reaction} by {@code created_at}. A reaction that was later
 * removed deletes its row and so disappears from the day it was given; changing a reaction's type keeps the row and
 * its day. Both are stated on the chart rather than corrected for.
 */
public interface ReactionActivity {

    /**
     * Reactions given on each UTC day in {@code [from, to]} to {@code postIds}. Days with none are absent. One
     * query for the whole set, served by {@code reactions_reaction_target_recent_idx} (V1049).
     */
    Map<LocalDate, Long> dailyOnPosts(Collection<UUID> postIds, LocalDate from, LocalDate to);
}
