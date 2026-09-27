package com.nexora.moderation.api;

import java.util.UUID;

/**
 * An account's moderation standing, reduced to the two numbers risk scoring needs.
 *
 * <p>Read by {@code security}'s scorer rather than inferred from signals, because both numbers can go <em>down</em>:
 * strikes decay and an appeal expunges them, and a reversed decision stops counting. A signal row recorded when the
 * decision was made cannot know either of those things happened.
 */
public interface AccountStanding {

    Standing standingOf(UUID userId);

    /**
     * @param activeStrikeWeight decayed total of the account's active strikes
     * @param upheldDecisions90d decisions against the account in the last 90 days still in effect
     */
    record Standing(double activeStrikeWeight, int upheldDecisions90d) {
        public static final Standing CLEAN = new Standing(0, 0);
    }
}
