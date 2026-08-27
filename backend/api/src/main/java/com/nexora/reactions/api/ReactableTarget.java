package com.nexora.reactions.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.Optional;
import java.util.UUID;

/**
 * The port {@code reactions} uses to ask another module about a target.
 *
 * <h2>Why an inverted dependency</h2>
 * {@code reactions} must not depend on {@code posts} or {@code comments}: it serves five target types, and
 * importing all of them would make it the module that transitively depends on everything, which is the
 * shape that makes a modular monolith stop being modular. So {@code reactions} declares what it needs — "is
 * this visible to this actor, and who authored it" — and each content module implements it.
 *
 * <p>The dependency therefore runs {@code posts → reactions.api} rather than {@code reactions → posts},
 * which also means a new reactable content type is a new implementation of this interface and no change
 * here.
 */
public interface ReactableTarget {

    /** Which target type this resolver handles. */
    ReactionTarget targetType();

    /**
     * Resolves a target for this actor.
     *
     * <p>Must apply the <b>full</b> privacy gate, not merely check existence. Reacting is an interaction with
     * content, so a target the actor cannot see must be indistinguishable from one that does not exist —
     * otherwise reactions become a probe for the existence of friends-only posts.
     *
     * @return the target's facts, or empty when it is absent, deleted, or invisible to this actor
     */
    Optional<Resolved> resolveForActor(NexoraPrincipal actor, UUID targetId);

    /**
     * Applies a delta to the target's own denormalised counter.
     *
     * <p>The sharded table is authoritative for a viral target; this keeps the cheap read on the content row
     * consistent with it. Called inside the same transaction as the shard update.
     */
    void adjustCounter(UUID targetId, int delta);

    /**
     * @param targetId  the resolved target
     * @param authorId  who wrote it, so a notification can be addressed and a self-reaction suppressed
     */
    record Resolved(UUID targetId, UUID authorId) {
    }
}
