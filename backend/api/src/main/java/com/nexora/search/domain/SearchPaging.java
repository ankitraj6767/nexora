package com.nexora.search.domain;

import com.nexora.search.api.SearchResults;

import java.util.List;
import java.util.UUID;

/**
 * Where a gated page of search results ends, and where the next one starts.
 *
 * <h2>The cursor points at a candidate, not at a result</h2>
 * The index returns candidates in order and the gate drops some of them. The next page must resume after the
 * last candidate this page <em>examined</em>, not after the last one it <em>showed</em>: otherwise a run of
 * withheld candidates at the end of a page — a prolific blocked author, say — would be re-examined on every
 * request and the viewer would page through the same window forever. The events discovery cursor follows the
 * same rule for the same reason.
 *
 * <h2>Two ways there is more</h2>
 * <ul>
 *   <li>The gate admitted more than a page. The page is cut at {@code pageSize} and the cursor sits on the
 *       candidate behind the last result shown. The extra admitted hit proves the next page is non-empty.</li>
 *   <li>The gate admitted a page or less, but the index returned every candidate it was asked for — so the
 *       index may hold more beyond them. The cursor sits on the last candidate. This is the honest short page
 *       {@code SearchService} describes: rather than looping until it fills, which would turn one slow query
 *       into an unbounded number, it says there is more to look at and lets the caller ask.</li>
 * </ul>
 * Otherwise the candidates ran out before the request did and there is nothing further.
 */
final class SearchPaging {

    private SearchPaging() {
    }

    /**
     * @param page     the results to return, at most {@code pageSize}
     * @param hasMore  whether a next page should be requested
     * @param cursorAt the candidate the next page resumes after, or null when there is no next page
     */
    record Window(List<SearchResults.Hit> page, boolean hasMore, SearchDocumentEntity cursorAt) {
    }

    /**
     * @param candidates the index rows in query order
     * @param hits       the gated hits in the same order, gathered up to {@code pageSize + 1}; each hit's id is
     *                   its candidate's {@code entity_id}
     * @param pageSize   results per page
     * @param requested  how many candidates the index was asked for
     */
    static Window window(List<SearchDocumentEntity> candidates,
                         List<SearchResults.Hit> hits,
                         int pageSize,
                         int requested) {
        if (hits.size() > pageSize) {
            UUID lastShown = hits.get(pageSize - 1).id();
            SearchDocumentEntity at = candidates.stream()
                    .filter(candidate -> candidate.getEntityId().equals(lastShown))
                    .findFirst()
                    // Unreachable while hits come from candidates; falling back to the last candidate would
                    // skip rows, so fall back to the conservative end instead.
                    .orElse(null);
            return new Window(List.copyOf(hits.subList(0, pageSize)), at != null, at);
        }
        if (!candidates.isEmpty() && candidates.size() >= requested) {
            return new Window(List.copyOf(hits), true, candidates.getLast());
        }
        return new Window(List.copyOf(hits), false, null);
    }
}
