package com.nexora.search.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.search.api.SearchResults;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Where a gated page ends and the next begins: the cursor sits on the last candidate examined, so a run of withheld
 * candidates cannot pin the viewer to the same window.
 */
class SearchPagingTest {

    private static final Instant NOW = Instant.parse("2026-10-01T09:00:00Z");

    private static List<SearchDocumentEntity> candidates(int count) {
        return IntStream.range(0, count)
                .mapToObj(i -> SearchDocumentEntity.forPost(Uuid7.generate(), Uuid7.generate(), "body " + i,
                        "PUBLIC", null, null, 0f, NOW.minusSeconds(i), NOW))
                .toList();
    }

    private static SearchResults.Hit hit(SearchDocumentEntity document) {
        return new SearchResults.Hit("POST", document.getEntityId(), null, null, null, List.of(), false, 0,
                null, null);
    }

    @Test
    void more_admitted_than_a_page_cuts_the_page_and_resumes_after_the_last_shown() {
        List<SearchDocumentEntity> rows = candidates(6);
        // Candidate 1 withheld by the gate; 0, 2, 3, 4 admitted — one more than a page of 3.
        List<SearchResults.Hit> hits = List.of(hit(rows.get(0)), hit(rows.get(2)), hit(rows.get(3)),
                hit(rows.get(4)));

        SearchPaging.Window window = SearchPaging.window(rows, hits, 3, 60);

        assertThat(window.page()).hasSize(3);
        assertThat(window.hasMore()).isTrue();
        assertThat(window.cursorAt()).isSameAs(rows.get(3));
    }

    @Test
    void a_short_page_from_a_full_candidate_batch_still_has_more() {
        List<SearchDocumentEntity> rows = candidates(6);
        // The gate withheld everything past the first: the index returned all six it was asked for.
        List<SearchResults.Hit> hits = List.of(hit(rows.getFirst()));

        SearchPaging.Window window = SearchPaging.window(rows, hits, 3, 6);

        assertThat(window.page()).hasSize(1);
        assertThat(window.hasMore()).isTrue();
        assertThat(window.cursorAt()).isSameAs(rows.getLast());
    }

    @Test
    void an_entirely_withheld_full_batch_advances_rather_than_repeating() {
        List<SearchDocumentEntity> rows = candidates(4);

        SearchPaging.Window window = SearchPaging.window(rows, List.of(), 2, 4);

        assertThat(window.page()).isEmpty();
        assertThat(window.hasMore()).isTrue();
        assertThat(window.cursorAt()).isSameAs(rows.getLast());
    }

    @Test
    void candidates_that_ran_out_end_the_results() {
        List<SearchDocumentEntity> rows = candidates(3);
        List<SearchResults.Hit> hits = rows.stream().map(SearchPagingTest::hit).toList();

        SearchPaging.Window window = SearchPaging.window(rows, hits, 3, 60);

        assertThat(window.page()).hasSize(3);
        assertThat(window.hasMore()).isFalse();
        assertThat(window.cursorAt()).isNull();
    }

    @Test
    void no_candidates_is_an_empty_last_page() {
        SearchPaging.Window window = SearchPaging.window(List.of(), List.of(), 20, 60);

        assertThat(window.page()).isEmpty();
        assertThat(window.hasMore()).isFalse();
    }
}
