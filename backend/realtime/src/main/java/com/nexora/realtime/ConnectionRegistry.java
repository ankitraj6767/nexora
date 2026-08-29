package com.nexora.realtime;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;

/**
 * Every connection this pod holds, indexed three ways.
 *
 * <p>By session id, to find one connection. By channel, because that is the question every delivery asks —
 * "who on this pod cares about {@code conversation:X}" — and answering it by walking all connections would be
 * O(connections) per notice. By user, to enforce the per-account connection cap and to close a user's sockets
 * when their session is revoked.
 *
 * <h2>The counting is per pod, and that is a documented weakness</h2>
 * "Five connections per user" is enforced against the connections <em>this</em> pod holds. With three gateway
 * pods behind a load balancer, a determined client can hold fifteen. Making the cap global would mean a Redis
 * counter incremented on connect and decremented on disconnect, and the decrement is the problem: a pod killed
 * by an OOM never runs it, so the counter drifts upward and the cap eventually locks legitimate users out of
 * their own account with no way to recover except manual intervention. A per-pod cap fails safe in the
 * direction that matters — it bounds the damage one client can do to one pod, which is what protects the
 * others, and it cannot lock anybody out.
 *
 * <p>Stated plainly rather than implied, because the number in the architecture document reads as global.
 */
@Component
public class ConnectionRegistry {

    private static final Logger log = LoggerFactory.getLogger(ConnectionRegistry.class);

    private final Map<String, RealtimeConnection> bySessionId = new ConcurrentHashMap<>();
    private final Map<String, Set<RealtimeConnection>> byChannel = new ConcurrentHashMap<>();
    private final Map<UUID, Set<RealtimeConnection>> byUser = new ConcurrentHashMap<>();
    private final Map<String, Set<RealtimeConnection>> byAddress = new ConcurrentHashMap<>();

    public ConnectionRegistry(MeterRegistry meters) {
        Gauge.builder("nexora.realtime.connections", bySessionId, Map::size)
                .description("WebSocket connections held by this pod")
                .register(meters);
        Gauge.builder("nexora.realtime.channels", byChannel, Map::size)
                .description("Distinct channels with at least one subscriber on this pod")
                .register(meters);
    }

    // ------------------------------------------------------------------ lifecycle

    void register(RealtimeConnection connection) {
        bySessionId.put(connection.id(), connection);
        byAddress.computeIfAbsent(connection.remoteAddress(), key -> new CopyOnWriteArraySet<>())
                .add(connection);
    }

    /** Called once AUTH succeeds, because the user is not known before that. */
    void attachUser(UUID userId, RealtimeConnection connection) {
        byUser.computeIfAbsent(userId, key -> new CopyOnWriteArraySet<>()).add(connection);
    }

    /**
     * Forgets a connection and every index entry it appears in.
     *
     * <p>Empty index buckets are removed rather than left behind. A gateway that ran for a week would
     * otherwise accumulate an entry per conversation anybody had ever opened — a slow leak that looks like
     * nothing until the heap dump.
     */
    void unregister(RealtimeConnection connection, UUID userId) {
        bySessionId.remove(connection.id());
        prune(byAddress, connection.remoteAddress(), connection);
        if (userId != null) {
            prune(byUser, userId, connection);
        }
        for (String channel : connection.subscriptions()) {
            prune(byChannel, channel, connection);
        }
    }

    // ------------------------------------------------------------------ subscriptions

    void subscribe(String channel, RealtimeConnection connection) {
        byChannel.computeIfAbsent(channel, key -> new CopyOnWriteArraySet<>()).add(connection);
    }

    void unsubscribe(String channel, RealtimeConnection connection) {
        prune(byChannel, channel, connection);
    }

    /** Everybody on this pod subscribed to a channel. Empty is the common case. */
    Collection<RealtimeConnection> subscribers(String channel) {
        Set<RealtimeConnection> found = byChannel.get(channel);
        return found == null ? List.of() : found;
    }

    // ------------------------------------------------------------------ limits and sweeps

    int connectionsFor(UUID userId) {
        Set<RealtimeConnection> found = byUser.get(userId);
        return found == null ? 0 : found.size();
    }

    int connectionsFrom(String remoteAddress) {
        Set<RealtimeConnection> found = byAddress.get(remoteAddress);
        return found == null ? 0 : found.size();
    }

    Collection<RealtimeConnection> forUser(UUID userId) {
        Set<RealtimeConnection> found = byUser.get(userId);
        return found == null ? List.of() : found;
    }

    /** A snapshot, for the maintenance sweeps. Copied so a concurrent close cannot break the iteration. */
    Collection<RealtimeConnection> all() {
        return List.copyOf(bySessionId.values());
    }

    public int size() {
        return bySessionId.size();
    }

    /** Distinct channels with at least one subscriber here. Used by the bus subscriber's diagnostics. */
    public Set<String> channels() {
        return Set.copyOf(byChannel.keySet());
    }

    private static <K> void prune(Map<K, Set<RealtimeConnection>> index, K key,
                                  RealtimeConnection connection) {
        index.computeIfPresent(key, (ignored, connections) -> {
            connections.remove(connection);
            return connections.isEmpty() ? null : connections;
        });
    }

    void logShape() {
        log.info("Realtime registry: {} connection(s), {} channel(s), {} account(s)",
                bySessionId.size(), byChannel.size(), byUser.size());
    }
}
