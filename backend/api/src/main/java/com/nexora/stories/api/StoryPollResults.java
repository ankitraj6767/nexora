package com.nexora.stories.api;

import java.util.List;

/**
 * A story poll as one viewer sees it.
 *
 * <h2>Counts are disclosed to the author and to people who have voted, and to nobody else</h2>
 * Showing the tally before somebody votes makes the poll a bandwagon; showing it to the author is the point of
 * asking. So {@code counts} and {@code totalVotes} are {@code null} for a viewer who has not voted, and populated
 * for the author and for a voter. Decided once, in {@code StoryProjector}, from the viewer id.
 *
 * <p>Who voted for what is not on this record at all, for anybody — the author sees totals, not names.
 *
 * @param options    the answers, in the order the author wrote them. A vote names an index into this list
 * @param counts     votes per option, index-aligned with {@code options}; {@code null} when not disclosed
 * @param totalVotes the sum of {@code counts}; {@code null} when not disclosed
 * @param viewerVote the caller's own vote, or {@code null} when they have not voted (always null for the author)
 * @param canVote    whether the caller may vote now: not the author, not voted yet, and the story still live
 */
public record StoryPollResults(
        List<String> options,
        List<Long> counts,
        Long totalVotes,
        Integer viewerVote,
        boolean canVote
) {
    public StoryPollResults {
        options = options == null ? List.of() : List.copyOf(options);
        counts = counts == null ? null : List.copyOf(counts);
    }
}
