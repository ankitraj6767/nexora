package com.nexora.posts.api;

import java.time.Instant;
import java.util.List;

/**
 * Windowed hashtag usage, for whoever computes trending.
 *
 * <h2>Why trending is computed from posts and not from searches</h2>
 * {@code search} owns {@code search_trending} and had no honest source for it. The two candidates in that module
 * are both wrong:
 *
 * <ul>
 *   <li>{@code search_query_log} stores the query <b>hashed</b> and carries no actor column at all. So it cannot
 *       produce a readable term and cannot count distinct searchers — both by design, because a per-account search
 *       log is one of the most sensitive things a platform can hold.</li>
 *   <li>{@code search_recent_query} does hold readable text, per account. Aggregating it would mean reading
 *       everybody's private search history to build a public list, which contradicts the rule recorded on
 *       {@code users:search-history:read:own} that no role reads a search history.</li>
 * </ul>
 *
 * <p>Hashtag usage in public posts has neither problem: it is content people published deliberately, it is already
 * world-readable, and it is what a trending list is actually about. So this port exists on {@code posts}, and
 * {@code search → posts} is a dependency the module already declares.
 *
 * <h2>Distinct authors, not occurrences</h2>
 * The count is of distinct <em>authors</em>. That is the anti-manipulation control and it is the reason this is a
 * port method rather than a query the caller could write differently: one account posting a tag two hundred times
 * contributes one, so gaming a trending list costs real accounts rather than real effort.
 */
public interface HashtagInsights {

    /**
     * Distinct authors who used each hashtag in a public post inside the window.
     *
     * <p><b>Public posts only.</b> A followers-only post using a tag contributes nothing, because a trending list is
     * a public surface and counting private content would let a closed group push a term onto it — and would make
     * the number reflect activity nobody reading the list can see.
     *
     * <p>Ungated deliberately, and safely: the caller is a worker computing an aggregate, not a viewer. Nothing
     * reaches a person from this — the output is a count per tag with no post ids and no author ids, so there is
     * nothing to leak even if a tag was used by somebody the reader has blocked.
     *
     * @param from inclusive lower bound on the post's creation
     * @param to   exclusive upper bound
     * @param limit how many tags to return, ordered by author count descending. Bounded because this is a group-by
     *              over the two largest tables in the module
     */
    List<Usage> hashtagAuthorCounts(Instant from, Instant to, int limit);

    /**
     * @param tag  lower-cased, without the leading {@code #}, as {@code posts_entity.hashtag} stores it
     * @param authors distinct accounts that used it — see the class comment on why this is not an occurrence count
     */
    record Usage(String tag, long authors) {
    }
}
