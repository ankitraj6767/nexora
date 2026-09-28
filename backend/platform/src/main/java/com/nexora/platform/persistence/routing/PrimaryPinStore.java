package com.nexora.platform.persistence.routing;

import com.nexora.platform.persistence.routing.ReadRoutingPolicy.PinState;

import java.time.Duration;
import java.util.Collection;

/**
 * Remembers, across requests and instances, which principals wrote recently.
 *
 * <p>The contract that matters is the failure mode: an implementation that cannot answer returns
 * {@link PinState#UNKNOWN}, which the router treats as pinned. A store outage therefore costs replica offload,
 * never read-your-writes.
 */
public interface PrimaryPinStore {

    /** Whether any of these principal keys wrote within its window. Empty keys are {@link PinState#NOT_PINNED}. */
    PinState lookup(Collection<String> principalKeys);

    /** Pins these principal keys to the primary for {@code window}. Never throws. */
    void pin(Collection<String> principalKeys, Duration window);
}
