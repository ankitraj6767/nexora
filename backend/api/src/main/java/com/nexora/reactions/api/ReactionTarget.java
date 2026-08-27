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
     * <p>{@code STORY}, {@code MESSAGE} and {@code SHORT_VIDEO} are valid in the schema and have no owning
     * module yet. Returning {@code 501} for them is more honest than accepting a reaction to a thing that
     * cannot exist, and it means the enum does not have to be edited when those modules land.
     */
    public boolean isImplemented() {
        return this == POST || this == COMMENT;
    }
}
