package com.nexora.reactions.api;

import com.nexora.platform.error.ErrorCode;

/**
 * What a reaction can be attached to.
 *
 * <p>Mirrors the {@code reactions_reaction_target_valid} check constraint. One table serves every target
 * type rather than a reactions table per content type: the write path, the sharded counters, the
 * one-per-actor rule and the idempotent-replace semantics are identical everywhere, and duplicating them
 * five times is five places for them to drift.
 *
 * <p>Each value carries the not-found code for its own content type, so a reaction to something the actor
 * cannot see returns the same {@code 404} that content would have returned on its own.
 */
public enum ReactionTarget {

    POST(ErrorCode.POST_NOT_FOUND),
    COMMENT(ErrorCode.COMMENT_NOT_FOUND),
    STORY(ErrorCode.STORY_NOT_FOUND),
    MESSAGE(ErrorCode.MESSAGE_NOT_FOUND),

    /**
     * Permitted by the schema and deliberately <b>never</b> implemented.
     *
     * <h2>Not a gap — reacting to a short video already works</h2>
     * A short video is a surface over a companion post, and {@code ShortVideoView} carries {@code postId} for
     * exactly this reason (its own javadoc: "The client uses {@code postId} for comments, reactions, bookmarks,
     * reposts and reporting"). So the working route for a short video is
     * {@code PUT /api/v1/reactions/POST/{postId}}, and the immersive player adds a scroll and a watch tracker
     * rather than a parallel social model.
     *
     * <h2>Why implementing it would be a defect rather than a feature</h2>
     * This entry used to be described alongside {@code STORY} as something that "becomes a new
     * {@code ReactableTarget} implementation when its module lands". The {@code shortvideo} module has landed,
     * and following that instruction would introduce a bug:
     * {@code ShortVideoProjector} reads both {@code reactionCount} and {@code viewerReaction} off the companion
     * post. A reaction stored under {@code SHORT_VIDEO} would be counted in
     * {@code reactions_counter_shard} under a different key and would be invisible to the projector — so the
     * player would show a reaction succeed and then render the count as zero, and the reactor's own state as
     * unset. Two places for one video's reactions, disagreeing.
     *
     * <p>The value is kept rather than removed from the enum and the check constraint. Dropping it would mean a
     * constraint change on {@code reactions_reaction} to delete a value that is provably unused — no route has
     * ever accepted it — which is migration risk bought for tidiness. It stays, documented, with
     * {@link #isImplemented()} returning false so the route answers {@code 501}.
     */
    SHORT_VIDEO(ErrorCode.POST_NOT_FOUND);

    private final ErrorCode notFoundCode;

    ReactionTarget(ErrorCode notFoundCode) {
        this.notFoundCode = notFoundCode;
    }

    public ErrorCode notFoundCode() {
        return notFoundCode;
    }

    /**
     * Whether this target type is reachable through the API today.
     *
     * <p>{@code SHORT_VIDEO} is the only value that returns false, and unlike the others it is not waiting for a
     * module — see its own documentation above. Returning {@code 501} for it is more honest than accepting a
     * reaction that would then be invisible to the surface that displays it.
     *
     * <p>This list must agree with the set of registered {@code ReactableTarget} beans, and the agreement is not
     * automatic — {@code ReactionService.resolverFor} throws {@code NOT_IMPLEMENTED} on a missing bean regardless
     * of what this says. A value marked implemented here with no bean produces a {@code 501} that claims to be
     * supported, so the two are changed together: {@code MESSAGE} moved into this list in the same change that
     * added {@code MessageReactableTarget}, and {@code STORY} in the one that added
     * {@code StoryReactableTarget}. {@code ReactionTargetCoverageTest} now checks the agreement in both
     * directions so it cannot drift again by hand.
     */
    public boolean isImplemented() {
        return this != SHORT_VIDEO;
    }
}
