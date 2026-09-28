package com.nexora.platform.persistence.routing;

import com.nexora.platform.persistence.routing.ReadRoutingPolicy.PinState;
import com.nexora.platform.persistence.routing.ReadRoutingPolicy.ReplicaStatus;
import com.nexora.platform.persistence.routing.RouteDecision.Reason;
import com.nexora.platform.persistence.routing.RouteDecision.Target;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Every branch of the routing rule.
 *
 * <p>The property that matters across all of them: the replica is chosen only when <em>every</em> input says it is
 * safe, and anything unknown — the pin store, the replica's lag — resolves to the primary.
 */
class ReadRoutingPolicyTest {

    /** A read that should go to the replica; each test flips one input. */
    private static final class Inputs implements ReadRoutingPolicy.Inputs {
        boolean readOnly = true;
        boolean forced;
        boolean onRequest = true;
        boolean requestPinned;
        ReplicaStatus replica = ReplicaStatus.HEALTHY;
        PinState pin = PinState.NOT_PINNED;
        final AtomicInteger pinLookups = new AtomicInteger();

        @Override public boolean readOnlyTransaction() { return readOnly; }
        @Override public boolean forcedPrimary() { return forced; }
        @Override public boolean onRequestThread() { return onRequest; }
        @Override public boolean requestPinned() { return requestPinned; }
        @Override public ReplicaStatus replicaStatus() { return replica; }

        @Override
        public PinState principalPin() {
            pinLookups.incrementAndGet();
            return pin;
        }
    }

    @Test
    @DisplayName("an unpinned read-only transaction on a request thread with a healthy replica reads the replica")
    void replica() {
        Inputs in = new Inputs();
        assertThat(ReadRoutingPolicy.decide(in)).isEqualTo(new RouteDecision(Target.REPLICA, Reason.READ_ONLY));
        assertThat(in.pinLookups).hasValue(1);
    }

    @Test
    @DisplayName("a write goes to the primary without consulting the pin store")
    void write() {
        Inputs in = new Inputs();
        in.readOnly = false;
        assertThat(ReadRoutingPolicy.decide(in).reason()).isEqualTo(Reason.WRITE);
        assertThat(in.pinLookups).hasValue(0);
    }

    @Test
    @DisplayName("DatabaseRouting.onPrimary wins over a read-only transaction")
    void forced() {
        Inputs in = new Inputs();
        in.forced = true;
        assertThat(ReadRoutingPolicy.decide(in).reason()).isEqualTo(Reason.FORCED);
    }

    @Test
    @DisplayName("schedulers and workers (no request) always use the primary")
    void background() {
        Inputs in = new Inputs();
        in.onRequest = false;
        assertThat(ReadRoutingPolicy.decide(in).reason()).isEqualTo(Reason.BACKGROUND);
        assertThat(in.pinLookups).hasValue(0);
    }

    @Test
    @DisplayName("a request that already wrote reads its own writes from the primary")
    void requestPinned() {
        Inputs in = new Inputs();
        in.requestPinned = true;
        assertThat(ReadRoutingPolicy.decide(in).reason()).isEqualTo(Reason.REQUEST_PINNED);
        assertThat(in.pinLookups).hasValue(0);
    }

    @Test
    @DisplayName("a lagging replica sends reads to the primary, before any Redis round trip")
    void lagging() {
        Inputs in = new Inputs();
        in.replica = ReplicaStatus.LAGGING;
        assertThat(ReadRoutingPolicy.decide(in).reason()).isEqualTo(Reason.REPLICA_LAGGING);
        assertThat(in.pinLookups).hasValue(0);
    }

    @Test
    @DisplayName("an unavailable replica sends reads to the primary")
    void unavailable() {
        Inputs in = new Inputs();
        in.replica = ReplicaStatus.UNAVAILABLE;
        assertThat(ReadRoutingPolicy.decide(in).reason()).isEqualTo(Reason.REPLICA_UNAVAILABLE);
    }

    @Test
    @DisplayName("a principal that wrote recently (another request, another instance) is pinned")
    void principalPinned() {
        Inputs in = new Inputs();
        in.pin = PinState.PINNED;
        assertThat(ReadRoutingPolicy.decide(in).reason()).isEqualTo(Reason.PRINCIPAL_PINNED);
    }

    @Test
    @DisplayName("an unanswerable pin store is treated as pinned (fail-safe)")
    void pinUnknown() {
        Inputs in = new Inputs();
        in.pin = PinState.UNKNOWN;
        assertThat(ReadRoutingPolicy.decide(in).target()).isEqualTo(Target.PRIMARY);
        assertThat(ReadRoutingPolicy.decide(in).reason()).isEqualTo(Reason.PIN_UNKNOWN);
    }

    @ParameterizedTest
    @EnumSource(Reason.class)
    @DisplayName("only READ_ONLY maps to the replica")
    void onlyOneReasonReadsTheReplica(Reason reason) {
        assertThat(reason.target() == Target.REPLICA).isEqualTo(reason == Reason.READ_ONLY);
    }
}
