package com.nexora.stories.api;

import java.util.List;

/**
 * A highlight opened: its header and the stories in it this viewer may see, in the owner's order.
 *
 * <p>Not paginated. A highlight is watched as one sequence exactly like a day's stories, and is bounded by the
 * same ceiling ({@code StoryHighlightRules.MAX_ITEMS_PER_HIGHLIGHT}), so a cursor would only mean a round trip
 * mid-swipe.
 */
public record StoryHighlightDetail(
        StoryHighlightView highlight,
        List<StoryView> stories
) {
    public StoryHighlightDetail {
        stories = stories == null ? List.of() : List.copyOf(stories);
    }
}
