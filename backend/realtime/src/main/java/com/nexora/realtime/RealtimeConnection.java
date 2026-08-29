package com.nexora.realtime;

import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

import java.io.IOException;
import java.time.Instant;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.atomic.AtomicReference;

/**
 * One live socket and everything the gateway knows about it.
 *
 * <h2>The access token is kept, not just the principal it produced</h2>
 * Because the principal alone cannot be re-checked. The 60-second re-check has to ask two questions — is this
 * token still valid, and is this session still live — and both need the token and its session id. Keeping only
 * the principal would leave a socket authenticated for as long as it stayed open, which for a WebSocket is
 * hours: signing out on a stolen laptop would close nothing.
 *
 * <p>The token is held in memory for the life of the connection and never logged, never echoed, and never
 * written anywhere. That is a real exposure and it is the smallest one available: the alternative — asking the
 * client to re-authenticate every minute — turns a background check into a visible interruption, and a client
 * that must keep the token to answer has the same exposure with more moving parts.
 *
 * <h2>Sends are synchronised; the rest is not</h2>
 * {@link WebSocketSession#sendMessage} is explicitly not thread-safe, and here it genuinely is called from
 * several threads: the inbound handler thread, the Redis listener thread, and the maintenance scheduler. So
 * every send goes through one lock on this object. Subscriptions use a copy-on-write set because they are read
 * on every delivery and written only on SUB/UNSUB.
 */
final class RealtimeConnection {

    private static final Logger log = LoggerFactory.getLogger(RealtimeConnection.class);

    private final WebSocketSession session;
    private final String remoteAddress;
    private final Instant connectedAt;
    private final FrameBudget budget;

    /** Null until AUTH succeeds. Replaced wholesale by the re-check, never mutated in place. */
    private final AtomicReference<Authenticated> authenticated = new AtomicReference<>();

    private final Set<String> subscriptions = new CopyOnWriteArraySet<>();
    private final Object sendLock = new Object();

    private volatile Instant lastCheckedAt;

    RealtimeConnection(WebSocketSession session, String remoteAddress, Instant connectedAt,
                       FrameBudget budget) {
        this.session = session;
        this.remoteAddress = remoteAddress;
        this.connectedAt = connectedAt;
        this.budget = budget;
        this.lastCheckedAt = connectedAt;
    }

    /** @param accessToken retained for the periodic re-check. See the class comment */
    record Authenticated(NexoraPrincipal principal, String accessToken) {
    }

    String id() {
        return session.getId();
    }

    String remoteAddress() {
        return remoteAddress;
    }

    Instant connectedAt() {
        return connectedAt;
    }

    boolean isOpen() {
        return session.isOpen();
    }

    boolean tryConsumeFrame() {
        return budget.tryConsume();
    }

    void authenticate(NexoraPrincipal principal, String accessToken) {
        authenticated.set(new Authenticated(principal, accessToken));
    }

    boolean isAuthenticated() {
        return authenticated.get() != null;
    }

    /** The principal, or null when this socket has not authenticated yet. */
    NexoraPrincipal principal() {
        Authenticated current = authenticated.get();
        return current == null ? null : current.principal();
    }

    String accessToken() {
        Authenticated current = authenticated.get();
        return current == null ? null : current.accessToken();
    }

    /** Replaces the principal after a successful re-check, keeping the same token. */
    void refreshPrincipal(NexoraPrincipal principal, Instant at) {
        Authenticated current = authenticated.get();
        if (current != null) {
            authenticated.set(new Authenticated(principal, current.accessToken()));
        }
        lastCheckedAt = at;
    }

    Instant lastCheckedAt() {
        return lastCheckedAt;
    }

    // ------------------------------------------------------------------ subscriptions

    Set<String> subscriptions() {
        return Set.copyOf(subscriptions);
    }

    boolean isSubscribed(String channel) {
        return subscriptions.contains(channel);
    }

    int subscriptionCount() {
        return subscriptions.size();
    }

    /** @return true when this is a new subscription, false when the client had already subscribed */
    boolean addSubscription(String channel) {
        return subscriptions.add(channel);
    }

    boolean removeSubscription(String channel) {
        return subscriptions.remove(channel);
    }

    // ------------------------------------------------------------------ output

    /**
     * Sends a frame.
     *
     * <p>Swallows an {@link IOException}: it means the socket is already gone, which is not an error the
     * caller can do anything about — the close handler will run and clean up. Propagating it would abort a
     * fan-out loop partway through and deny the frame to every remaining subscriber.
     */
    void send(String frame) {
        synchronized (sendLock) {
            if (!session.isOpen()) {
                return;
            }
            try {
                session.sendMessage(new TextMessage(frame));
            } catch (IOException | IllegalStateException e) {
                log.debug("Frame dropped on session {}: {}", session.getId(), e.toString());
            }
        }
    }

    /** Closes with a status, best effort. */
    void close(CloseStatus status) {
        synchronized (sendLock) {
            try {
                if (session.isOpen()) {
                    session.close(status);
                }
            } catch (IOException | IllegalStateException e) {
                log.debug("Close failed on session {}: {}", session.getId(), e.toString());
            }
        }
    }
}
