package com.nexora.platform.persistence.routing;

import com.nexora.platform.persistence.routing.RouteDecision.Reason;

/**
 * The routing rule, as a pure function of what the router can observe.
 *
 * <p>Kept free of Spring, JDBC and Redis so every branch is unit-testable ({@code ReadRoutingPolicyTest}) and so the
 * rule can be read in one place. The order of the checks is the design:
 *
 * <ol>
 *   <li><b>Not read-only → primary.</b> Writes, and any connection taken outside a read-only transaction.</li>
 *   <li><b>Forced → primary.</b> {@link DatabaseRouting#onPrimary} for reads that must not be stale.</li>
 *   <li><b>Not on a request thread → primary.</b> Schedulers, workers, event handlers and startup never read from
 *       the replica. They are the code that acts on data rather than displays it — a retention job, an outbox
 *       drain or a fan-out deciding from a lagging copy is a correctness bug, not a stale page.</li>
 *   <li><b>This request wrote → primary</b> for the rest of it.</li>
 *   <li><b>Replica unavailable or lagging → primary.</b> Checked before the pin store so a replica outage costs no
 *       Redis round trip per read.</li>
 *   <li><b>Principal pinned, or pin state unknown → primary.</b> The pin store is consulted last and lazily,
 *       because it is the only check that costs a network call.</li>
 *   <li>Otherwise <b>replica</b>.</li>
 * </ol>
 */
public final class ReadRoutingPolicy {

    /** Where the replica stands, from {@link ReplicaHealthMonitor}. */
    public enum ReplicaStatus {
        HEALTHY,
        LAGGING,
        UNAVAILABLE
    }

    /** What the pin store says about a principal. */
    public enum PinState {
        PINNED,
        NOT_PINNED,
        /** The store failed or is inside its failure window. Treated as {@link #PINNED}. */
        UNKNOWN
    }

    /** The router's observations. {@link #principalPin()} is only called when every cheaper check allows it. */
    public interface Inputs {

        boolean readOnlyTransaction();

        boolean forcedPrimary();

        boolean onRequestThread();

        boolean requestPinned();

        ReplicaStatus replicaStatus();

        PinState principalPin();
    }

    private ReadRoutingPolicy() {
    }

    public static RouteDecision decide(Inputs in) {
        if (!in.readOnlyTransaction()) {
            return RouteDecision.of(Reason.WRITE);
        }
        if (in.forcedPrimary()) {
            return RouteDecision.of(Reason.FORCED);
        }
        if (!in.onRequestThread()) {
            return RouteDecision.of(Reason.BACKGROUND);
        }
        if (in.requestPinned()) {
            return RouteDecision.of(Reason.REQUEST_PINNED);
        }
        ReplicaStatus replica = in.replicaStatus();
        if (replica == ReplicaStatus.LAGGING) {
            return RouteDecision.of(Reason.REPLICA_LAGGING);
        }
        if (replica != ReplicaStatus.HEALTHY) {
            return RouteDecision.of(Reason.REPLICA_UNAVAILABLE);
        }
        PinState pin = in.principalPin();
        if (pin == PinState.NOT_PINNED) {
            return RouteDecision.of(Reason.READ_ONLY);
        }
        return RouteDecision.of(pin == PinState.PINNED ? Reason.PRINCIPAL_PINNED : Reason.PIN_UNKNOWN);
    }
}
