package com.nexora.feed.api;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.nexora.posts.api.PostView;
import io.swagger.v3.oas.annotations.media.Schema;

import java.util.List;

/** Stable, unranked Following/Friends continuation. Null only when the current feed is exhausted. */
@JsonInclude(JsonInclude.Include.ALWAYS)
public record ChronologicalFeedPage(Kind kind, List<PostView> items,
        @Schema(nullable = true, requiredMode = Schema.RequiredMode.REQUIRED) String nextCursor,
        int followedSharePercent, int rankingVersion) {
    public enum Kind { FOLLOWING, FRIENDS }

    public ChronologicalFeedPage {
        items = List.copyOf(items);
    }
}
