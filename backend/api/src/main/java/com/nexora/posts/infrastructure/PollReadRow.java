package com.nexora.posts.infrastructure;

import java.time.Instant;
import java.util.UUID;

/** Scalar facts from one poll hydration statement; option fields are nullable when there are no options. */
public record PollReadRow(UUID postId, UUID pollId, String question, boolean multipleChoice,
                          Instant closesAt, int totalVotes, UUID optionId, String optionLabel,
                          Integer voteCount, boolean selected) {
}
