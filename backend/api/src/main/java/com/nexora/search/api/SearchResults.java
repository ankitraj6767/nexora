package com.nexora.search.api;

import java.util.List;
import java.util.UUID;

/**
 * What a search returns.
 *
 * <h2>{@code hasMore} rather than a total count</h2>
 * There is no {@code totalResults} field, and its absence is deliberate. A total is expensive (it means
 * counting rows the query is otherwise allowed to stop early on) and, worse, it would be a lie: the number
 * of index matches is not the number of results the viewer may see, because the privacy gate drops rows
 * afterwards. Reporting "312 results" above a list of nine is the kind of detail that makes people distrust
 * a whole product.
 *
 * @param results  in rank order, already gated
 * @param hasMore  whether a further page exists. Derived from over-fetching by one, so it is a fact rather
 *                 than an estimate
 * @param nextCursor opaque continuation, or null at the end of the results
 * @param degraded true when the search ran without part of its index — for example if the trending
 *                 computation has never run. Surfaced so a client can say "showing partial results" instead
 *                 of implying the index is complete
 */
public record SearchResults(
        List<Hit> results,
        boolean hasMore,
        String nextCursor,
        boolean degraded
) {

    public static SearchResults empty() {
        return new SearchResults(List.of(), false, null, false);
    }

    public static SearchResults of(List<Hit> hits, boolean hasMore, String nextCursor) {
        return new SearchResults(List.copyOf(hits), hasMore, nextCursor, false);
    }

    /**
     * One result.
     *
     * <p>Intentionally thin. A hit carries an id, a type and enough to render one row; a client that needs
     * the full object fetches it by id through that type's own endpoint, which re-runs that endpoint's gate.
     * Embedding whole profiles or posts here would mean search became a second, parallel read path for every
     * entity — with its own projection to keep in step and its own chance to leak a field the real endpoint
     * withholds.
     *
     * @param type   {@code USER} | {@code POST} | {@code HASHTAG} | {@code COMMUNITY} | {@code PAGE} |
     *               {@code EVENT}
     * @param title  display name for a person, the tag for a hashtag, null for a post
     * @param snippet a short excerpt. Not highlighted with markup — clients receive plain text and the
     *                matched terms separately, for the same reason post bodies carry no markup
     * @param matchedTerms the query terms that matched, so a client can highlight without guessing
     */
    public record Hit(
            String type,
            UUID id,
            String handle,
            String title,
            String snippet,
            List<String> matchedTerms,
            boolean verified,
            long popularity
    ) {
    }
}
