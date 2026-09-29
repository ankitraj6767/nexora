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
 *                 than an estimate — with one stated exception on the cursor-paged surfaces (posts, videos):
 *                 when the gate withheld enough of a full candidate batch that the page came up short, the
 *                 index still has rows beyond it, so {@code hasMore} is true and the next page may be short
 *                 too. See {@code SearchPaging}
 * @param nextCursor opaque continuation for {@code /search/posts} and {@code /search/videos}, bound to the
 *                 viewer, the query and every filter; null at the end, and always null on the unpaginated
 *                 surfaces (people, hashtags, combined)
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
     * Results produced without the search index — handle autocomplete's fallback when the index query fails
     * ({@code RUNBOOKS.md} RB-33). Unpaginated, and the index-only fields of each hit (snippet, verified,
     * popularity, account kind) are absent rather than guessed.
     */
    public static SearchResults degraded(List<Hit> hits, boolean hasMore) {
        return new SearchResults(List.copyOf(hits), hasMore, null, true);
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
     * @param verified the profile's verified flag for a {@code USER} hit (from the index, refreshed by the
     *                 reconciliation loop); false for every other type
     * @param mediaKind {@code POST} only: {@code SHORT_VIDEO} for a short video's companion post,
     *                 {@code VIDEO}, {@code IMAGE}, or null for a post without media. Lets a client label a
     *                 result as a video without fetching it. The id is still the post id, and the post's own
     *                 endpoint is what renders it
     * @param accountKind {@code USER} only: {@code CREATOR}, {@code BUSINESS}, or null for a personal account
     */
    public record Hit(
            String type,
            UUID id,
            String handle,
            String title,
            String snippet,
            List<String> matchedTerms,
            boolean verified,
            long popularity,
            String mediaKind,
            String accountKind
    ) {
    }
}
