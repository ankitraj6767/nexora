package com.nexora.platform.persistence.routing;

/**
 * Where one connection acquisition went, and why.
 *
 * <p>The reason is a metric tag ({@code nexora_db_route_total{target, reason}}), so it is a closed, low-cardinality
 * set. Every primary reason is a <em>safe</em> answer: nothing here can send a read that needs fresh data to the
 * replica, and anything the router cannot establish ends in {@link Target#PRIMARY}.
 */
public record RouteDecision(Target target, Reason reason) {

    public enum Target {
        PRIMARY,
        REPLICA;

        /** The metric tag value. */
        public String tag() {
            return name().toLowerCase(java.util.Locale.ROOT);
        }
    }

    public enum Reason {
        /** Not a read-only transaction: a write, or a connection used outside any read-only transaction. */
        WRITE(Target.PRIMARY),
        /** Code asked for the primary explicitly ({@link DatabaseRouting#onPrimary}). */
        FORCED(Target.PRIMARY),
        /** Not on an HTTP request thread: schedulers, workers, outbox handlers, startup, async executors. */
        BACKGROUND(Target.PRIMARY),
        /** This request already committed a write. */
        REQUEST_PINNED(Target.PRIMARY),
        /** The principal (user or device) committed a write within the pin window, in this or another request. */
        PRINCIPAL_PINNED(Target.PRIMARY),
        /** The pin store could not answer. Unknown is treated as pinned. */
        PIN_UNKNOWN(Target.PRIMARY),
        /** The replica is unreachable, or the monitor has not reported recently. */
        REPLICA_UNAVAILABLE(Target.PRIMARY),
        /** The replica is reachable and further behind than {@code max-lag}. */
        REPLICA_LAGGING(Target.PRIMARY),
        /** The replica was chosen and then refused a connection; this read fell back. */
        REPLICA_FAILOVER(Target.PRIMARY),
        /** A read-only transaction with nothing pinning it. */
        READ_ONLY(Target.REPLICA);

        private final Target target;

        Reason(Target target) {
            this.target = target;
        }

        public Target target() {
            return target;
        }

        /** The metric tag value. */
        public String tag() {
            return name().toLowerCase(java.util.Locale.ROOT);
        }
    }

    public static RouteDecision of(Reason reason) {
        return new RouteDecision(reason.target(), reason);
    }

    public boolean isReplica() {
        return target == Target.REPLICA;
    }
}
