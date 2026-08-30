package com.nexora.posts.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A poll as one viewer may see it.
 *
 * <h2>Per-option counts are withheld until the viewer votes or the poll closes</h2>
 * {@code resultsVisible} says which state this is in, and when it is false every {@link Option#voteCount} is
 * {@code null} rather than zero. Null, not zero, is the whole point: a client cannot accidentally render "0
 * votes" for an option with two hundred, and a reviewer reading the JSON can see the difference between
 * "withheld" and "nobody picked this".
 *
 * <p>The reason for withholding is the bandwagon effect — a visible leading option measurably pulls
 * subsequent votes toward it, so a poll that shows running totals measures its own first few voters rather
 * than its audience. Revealing on vote keeps the incentive to participate, which is why it is not withheld
 * until close.
 *
 * <p>{@code totalVotes} is <b>always</b> present, deliberately. "1.2k people voted" is a legitimate reason to
 * engage and gives away nothing about which way the poll is going.
 *
 * @param totalVotes     distinct voters, never selections. For a multiple-choice poll the option counts sum
 *                       to more than this, which is correct — see {@code PollEntity.totalVotes}
 * @param viewerOptionIds the options this viewer chose; empty when they have not voted or are anonymous
 * @param resultsVisible whether per-option counts are populated
 * @param canVote        computed server-side: open, and either not yet voted or multiple-choice-changeable.
 *                       Present so a client never renders an option row that would be refused
 */
public record PollView(
        UUID id,
        String question,
        boolean multipleChoice,
        Instant closesAt,
        boolean closed,
        int totalVotes,
        List<Option> options,
        List<UUID> viewerOptionIds,
        boolean resultsVisible,
        boolean canVote
) {

    /**
     * @param voteCount null when {@code resultsVisible} is false. Never zero-as-a-placeholder
     */
    public record Option(UUID id, String label, Integer voteCount) {
    }
}
