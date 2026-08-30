package com.nexora.privacy.api;

/**
 * Whether the container an item lives in admits this viewer.
 *
 * <h2>Why this is an enum and not a boolean</h2>
 * There are three states, not two, and collapsing them is a leak in one direction and a blackout in the other.
 * "This is not a community post" and "this is a community post the viewer may not read" are both false-ish, and
 * a single {@code boolean} forces a caller to pick which one {@code false} means:
 *
 * <ul>
 *   <li>if {@code false} means "withheld", every ordinary post on the platform becomes invisible;</li>
 *   <li>if {@code false} means "not applicable", every community post becomes world-readable.</li>
 * </ul>
 *
 * <p>A {@code Boolean} with {@code null} for the third state would work and is what {@link ContentLabel} does,
 * but a nullable boolean in a nine-argument signature is exactly the parameter somebody unboxes without
 * thinking. Three named constants cannot be got wrong by accident, and the compiler's exhaustiveness check on
 * the switch that consumes them means a fourth state could not be added silently.
 *
 * <h2>This deliberately does not name communities</h2>
 * {@code privacy} must not import {@code communities} — {@code communities} asks {@code privacy} for
 * interaction decisions, so the dependency would be a cycle. The same reasoning gives {@link ContentLabel} its
 * three booleans instead of a {@code moderation} type. So this is phrased as a container gate: the evaluator
 * knows only that something admitted or withheld the viewer, and {@code posts} supplies the answer.
 */
public enum CommunityGate {

    /**
     * The item is not in a container, so there is nothing to check.
     *
     * <p>The overwhelmingly common case: an ordinary post. Named rather than represented by absence so a caller
     * has to state it.
     */
    NOT_APPLICABLE,

    /** The item is in a container and the container admits this viewer. Says nothing about the audience. */
    READABLE,

    /**
     * The item is in a container this viewer <em>moderates</em>, and is being read to be moderated.
     *
     * <p>Strictly stronger than {@link #READABLE}: it suppresses the audience and ceiling stages, so the author's
     * per-item audience choice and their standing visibility ceiling do not decide whether a moderator may look
     * at something submitted to their container for review.
     *
     * <h2>Why this state has to exist</h2>
     * Without it a held post is <b>unreviewable and therefore permanent</b>. An approval queue read runs through
     * the same gate as any other read, so a post whose author's audience or ceiling does not admit the moderator
     * is filtered out of the only surface that can publish or reject it. The post is then invisible to everyone
     * including its author's own community timeline, sits in {@code PENDING_APPROVAL} forever, and no error is
     * raised anywhere — the queue simply looks empty. That is not a theoretical case: it is what happens by
     * default for any author whose audience is narrower than {@code PUBLIC}, which is most of them.
     *
     * <h2>Why it is not just "moderators see everything"</h2>
     * This is granted only for reading a container's <em>review queue</em>, never for reading its ordinary
     * timeline. A moderator scrolling a community sees exactly what other members see. Granting it on the
     * timeline would turn moderating a community into a standing exemption from every member's audience choice,
     * which is a different and much larger thing than being able to action a submission.
     *
     * <p>Blocks, account state, deletion and safety labels all still apply. A block still wins, which does mean
     * an author who blocks every moderator of a community leaves their own post permanently held. That is
     * contained — the post stays invisible to everybody, so nothing leaks — and it is the author's own action,
     * so it is a better failure than making a moderation surface a way around a block.
     */
    MODERATES,

    /**
     * The item is in a container that does not admit this viewer.
     *
     * <p>Denies as a not-found rather than a forbidden, because the container's own visibility rule has already
     * decided how much to reveal. A community that answers {@code 404} to non-members must not have its posts
     * answer {@code 403} — that would confirm the community exists through its content.
     */
    WITHHELD;

    /** Whether the container blocks this read. */
    public boolean denies() {
        return this == WITHHELD;
    }

    /**
     * Whether the container's own authority replaces the author's audience choice for this read.
     *
     * <p>True only for {@link #MODERATES}. Read by the evaluator to skip the audience and ceiling stages; see
     * that constant for why anything less makes held posts permanent.
     */
    public boolean supersedesAudience() {
        return this == MODERATES;
    }
}
