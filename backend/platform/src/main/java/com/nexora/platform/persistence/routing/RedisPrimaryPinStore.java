package com.nexora.platform.persistence.routing;

import com.nexora.platform.persistence.routing.ReadRoutingPolicy.PinState;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.connection.RedisStringCommands;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.types.Expiration;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.Collection;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicLong;

/**
 * {@link PrimaryPinStore} in Redis: one key per principal, {@code SET … PX <window>}.
 *
 * <h2>Fail-safe in both directions</h2>
 * A failed <b>lookup</b> answers {@link PinState#UNKNOWN}, so that read goes to the primary.
 *
 * <p>A failed <b>pin</b> is the subtler case: the write committed, the pin did not land, and the principal's next
 * request — possibly on another instance — would find no pin and read a replica that may not have the write yet.
 * This instance cannot fix the other instances, but it can stop trusting the store: for one pin window after any
 * failure every lookup here answers {@code UNKNOWN}. When Redis is down for everyone, every instance's lookups fail
 * too, so every instance reads from the primary — the outage costs offload, not correctness. The residual gap is a
 * pin write failing on one instance while lookups succeed on another; it is bounded by the replica lag the monitor
 * tolerates, and counted in {@code nexora_db_pin_store_failures_total{op="pin"}} so it is visible.
 */
public class RedisPrimaryPinStore implements PrimaryPinStore {

    private static final Logger log = LoggerFactory.getLogger(RedisPrimaryPinStore.class);

    static final String KEY_PREFIX = "nexora:v1:dbpin:";
    private static final byte[] PINNED = "1".getBytes(StandardCharsets.UTF_8);

    private final StringRedisTemplate redis;
    private final Clock clock;
    private final Duration failureWindow;
    private final AtomicLong untrustedUntilMillis = new AtomicLong();
    private final Counter lookupFailures;
    private final Counter pinFailures;

    public RedisPrimaryPinStore(StringRedisTemplate redis, Clock clock, Duration failureWindow,
                                MeterRegistry meters) {
        this.redis = Objects.requireNonNull(redis);
        this.clock = Objects.requireNonNull(clock);
        this.failureWindow = Objects.requireNonNull(failureWindow);
        this.lookupFailures = meters == null ? null
                : Counter.builder("nexora_db_pin_store_failures_total").tag("op", "lookup").register(meters);
        this.pinFailures = meters == null ? null
                : Counter.builder("nexora_db_pin_store_failures_total").tag("op", "pin").register(meters);
    }

    @Override
    public PinState lookup(Collection<String> principalKeys) {
        if (principalKeys == null || principalKeys.isEmpty()) {
            return PinState.NOT_PINNED;
        }
        if (clock.millis() < untrustedUntilMillis.get()) {
            return PinState.UNKNOWN;
        }
        try {
            List<String> values = redis.opsForValue().multiGet(principalKeys.stream().map(k -> KEY_PREFIX + k).toList());
            if (values == null) {
                // Returned inside a pipeline or transaction, neither of which this is. Unknown, not "not pinned".
                return PinState.UNKNOWN;
            }
            return values.stream().anyMatch(Objects::nonNull) ? PinState.PINNED : PinState.NOT_PINNED;
        } catch (RuntimeException e) {
            fail(lookupFailures, "lookup", e);
            return PinState.UNKNOWN;
        }
    }

    @Override
    public void pin(Collection<String> principalKeys, Duration window) {
        if (principalKeys == null || principalKeys.isEmpty()) {
            return;
        }
        Expiration expiration = Expiration.milliseconds(Math.max(1, window.toMillis()));
        try {
            redis.executePipelined((RedisCallback<Object>) connection -> {
                for (String key : principalKeys) {
                    connection.stringCommands().set((KEY_PREFIX + key).getBytes(StandardCharsets.UTF_8), PINNED,
                            expiration, RedisStringCommands.SetOption.upsert());
                }
                return null;
            });
        } catch (RuntimeException e) {
            fail(pinFailures, "pin", e);
        }
    }

    private void fail(Counter counter, String op, RuntimeException e) {
        long until = clock.millis() + failureWindow.toMillis();
        long previous = untrustedUntilMillis.getAndSet(until);
        if (counter != null) {
            counter.increment();
        }
        // Once per failure window rather than once per read: during an outage this would otherwise log on every
        // read-only transaction on every instance.
        if (clock.millis() >= previous) {
            log.warn("Primary pin store {} failed; reads on this instance go to the primary for {} (fail-safe). "
                     + "Cause: {}", op, failureWindow, e.toString());
        }
    }
}
