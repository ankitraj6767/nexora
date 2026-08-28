package com.nexora.moderation.api;

import java.util.UUID;

/**
 * Whether an account may currently use a capability.
 *
 * <h2>Checked on the write path, not only lifted by a worker</h2>
 * A restriction is enforced when the action is attempted. That is what makes "you cannot comment for 24 hours"
 * true for exactly 24 hours: a worker that has fallen behind must not mean a restriction quietly outlasts its
 * stated end, and a worker that has not run yet must not mean the restriction never started.
 *
 * <h2>Why a port and not a shared table read</h2>
 * {@code posts}, {@code comments} and {@code messaging} all need this, and none of them should be able to read
 * {@code moderation_restriction} — a module that can read another's tables can also come to depend on their
 * shape, and the restriction ladder is expected to change. This interface is the whole of what they need: one
 * boolean, and a throw that produces the right error.
 *
 * <h2>Fail closed on a restriction check, open on nothing</h2>
 * If the check cannot run, the implementation refuses the action. That is the opposite of the choice made for
 * read budgets, and for a reason: failing open here means a suspended harasser can post during a database
 * blip, and the whole value of the restriction is that it holds. A user briefly told "try again shortly" is a
 * far smaller harm.
 */
public interface RestrictionCheck {

    /** Whether the capability is currently taken away from this account. */
    boolean isRestricted(UUID userId, Capability capability);

    /**
     * Refuses the action when the capability is restricted.
     *
     * <p>Throws {@code ACCOUNT_RESTRICTED} with the expiry in the error metadata, so a client can say when the
     * restriction ends rather than only that it exists. Telling somebody "you can't do that" without saying
     * for how long is the difference between a penalty and a mystery.
     *
     * @throws com.nexora.platform.error.NexoraException {@code ACCOUNT_RESTRICTED} or
     *         {@code ACCOUNT_SUSPENDED}
     */
    void requireNotRestricted(UUID userId, Capability capability);

    /** What can be taken away. Mirrors {@code moderation_restriction.capability}'s check constraint. */
    enum Capability {
        POST, COMMENT, MESSAGE, FOLLOW, COMMUNITY_CREATE, STORY, REACT, REPORT
    }
}
