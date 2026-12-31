package com.nexora.feed.api;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.nexora.posts.api.PostView;
import io.swagger.v3.oas.annotations.media.Schema;

import java.util.List;

/**
 * The additive HOME browse receipt. A retained snapshot is bounded and does not claim all history.
 * The opaque successor is present only for MORE, including a short or empty page with more work.
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
public record RankedHomePage(Kind kind, List<PostView> items,
                             @Schema(nullable = true, requiredMode = Schema.RequiredMode.REQUIRED)
                             String nextCursor,
                             int followedSharePercent, int rankingVersion, Continuation continuation) {
    public enum Kind { HOME }
    public enum Continuation { MORE, EXHAUSTED, RETAINED_LIMIT }

    public RankedHomePage {
        items = List.copyOf(items);
    }
}
