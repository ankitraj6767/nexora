package com.nexora.search.api;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;

import java.util.List;

/** Bounded, stable continuation of a single people or creators search. */
@JsonInclude(JsonInclude.Include.ALWAYS)
public record PeopleSearchPage(List<SearchResults.Hit> results,
        @Schema(nullable = true, requiredMode = Schema.RequiredMode.REQUIRED) String nextCursor,
        Continuation continuation) {
    public enum Continuation { MORE, EXHAUSTED, RETAINED_LIMIT }

    public PeopleSearchPage {
        results = List.copyOf(results);
        if ((continuation == Continuation.MORE) != (nextCursor != null)) {
            throw new IllegalArgumentException("Inconsistent search continuation.");
        }
    }
}
