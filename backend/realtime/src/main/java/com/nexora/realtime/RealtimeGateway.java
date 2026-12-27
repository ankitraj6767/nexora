package com.nexora.realtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.messaging.domain.MessageService;
import com.nexora.messaging.domain.PresenceService;
import com.nexora.messaging.domain.ReceiptService;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.platform.security.JwtService;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.platform.security.SessionRevocationCheck;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The {@code /ws} protocol.
 *
 * <p>Implements the frame table in {@code docs/api/API_SPEC.md} §3 and the handshake and limits in
 * {@code docs/architecture/SYSTEM_ARCHITECTURE.md} §3.
 *
 * <h2>The authorization the interceptor cannot do</h2>
 * {@code AuthorizationInterceptor} runs a nine-rung ladder before every HTTP handler, driven by
 * {@code @RequiresPermission} on a {@code HandlerMethod}. A frame has no handler method, so none of it applies
 * and every rung this gateway needs is re-expressed here, in the same order and against the same
 * {@link Permission} constants the REST controllers declare:
 *
 * <ol>
 *   <li><b>Authentication</b> — the {@code AUTH} frame, inside a deadline, verified with the same
 *       {@link JwtService} the HTTP filter uses.</li>
 *   <li><b>Session liveness</b> — {@link SessionRevocationCheck} at authentication and again every minute,
 *       because a socket authenticated once would otherwise outlive a revoked session for hours.</li>
 *   <li><b>Account state</b> — a suspended account may read and may not write, exactly as over HTTP.</li>
 *   <li><b>Permission</b> — checked per frame type before the service is called.</li>
 * </ol>
 *
 * <p>What is deliberately <em>not</em> re-implemented: the ABAC guards. They are not skipped — they live
 * inside the services a frame calls, which is where {@code ConversationMembership} and the rate limiters
 * already are. A frame reaches the same {@code MessageService.send} as a REST request, so it is subject to the
 * same checks by construction rather than by a parallel implementation that could drift.
 *
 * <h2>A domain error is an ERROR frame; a protocol error closes the socket</h2>
 * The distinction matters and it is not arbitrary. A message refused for a block, a rate limit or an empty
 * body is a normal outcome the client should show the user, and closing the connection would make one refused
 * send look like a network failure. A malformed frame, an unknown type, an unpermitted subscription or an
 * exceeded frame rate mean the client is not speaking this protocol correctly, and continuing produces a
 * session that appears healthy while doing nothing — so those close, with the code from the spec.
 */
@Component
public class RealtimeGateway extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(RealtimeGateway.class);

    /** Session attribute holding the {@link RealtimeConnection}. */
    static final String CONNECTION = "nexora.connection";
    /** Session attribute holding the client's address, resolved at handshake. */
    static final String REMOTE_ADDRESS = "nexora.remoteAddress";

    private final Frames frames;
    private final ConnectionRegistry registry;
    private final ChannelSubscriptionGuard guard;
    private final JwtService jwt;
    private final PrincipalLoader principals;
    private final SessionRevocationCheck revocations;
    private final MessageService messages;
    private final ReceiptService receipts;
    private final PresenceService presence;
    private final RealtimeBus bus;
    private final Clock clock;
    private final NexoraProperties.Realtime config;

    private final Counter accepted;
    private final Counter authenticatedCounter;
    private final Counter refused;
    private final Counter framesIn;

    public RealtimeGateway(Frames frames,
                           ConnectionRegistry registry,
                           ChannelSubscriptionGuard guard,
                           JwtService jwt,
                           PrincipalLoader principals,
                           SessionRevocationCheck revocations,
                           MessageService messages,
                           ReceiptService receipts,
                           PresenceService presence,
                           RealtimeBus bus,
                           Clock clock,
                           NexoraProperties properties,
                           MeterRegistry meters) {
        this.frames = frames;
        this.registry = registry;
        this.guard = guard;
        this.jwt = jwt;
        this.principals = principals;
        this.revocations = revocations;
        this.messages = messages;
        this.receipts = receipts;
        this.presence = presence;
        this.bus = bus;
        this.clock = clock;
        this.config = properties.realtime();

        this.accepted = Counter.builder("nexora.realtime.connection.accepted").register(meters);
        this.authenticatedCounter = Counter.builder("nexora.realtime.connection.authenticated")
                .register(meters);
        this.refused = Counter.builder("nexora.realtime.connection.refused").register(meters);
        this.framesIn = Counter.builder("nexora.realtime.frame.inbound").register(meters);
    }

    // ------------------------------------------------------------------ lifecycle

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        String address = String.valueOf(session.getAttributes().getOrDefault(REMOTE_ADDRESS, "unknown"));

        /*
         * The per-address cap is checked before anything else, and before authentication, because it is the
         * only control that applies to a socket nobody has identified yet. An unauthenticated socket already
         * costs a file descriptor and a buffer; without this, one host can take a pod's whole connection
         * budget without ever presenting a token.
         */
        if (registry.connectionsFrom(address) >= config.maxConnectionsPerIp()) {
            refused.increment();
            log.info("Refusing connection from {}: {} already open", address,
                    registry.connectionsFrom(address));
            closeWith(session, Frames.TOO_MANY_CONNECTIONS,
                    "TOO_MANY_CONNECTIONS", "Too many connections from this address.");
            return;
        }

        RealtimeConnection connection = new RealtimeConnection(session, address, clock.instant(),
                new FrameBudget(clock, config.maxFramesPerSecond()));
        session.getAttributes().put(CONNECTION, connection);
        registry.register(connection);
        accepted.increment();

        // No READY yet, and no greeting frame at all. The client's next move is AUTH, and the deadline for it
        // is enforced by RealtimeMaintenance rather than a timer per socket — see that class.
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        RealtimeConnection connection = connection(session);
        if (connection == null) {
            return;
        }
        NexoraPrincipal principal = connection.principal();
        UUID userId = principal == null ? null : principal.userId();

        registry.unregister(connection, userId);

        if (userId != null && registry.connectionsFor(userId) == 0) {
            /*
             * The last socket for this account on this pod has gone, so mark them offline — but only if this
             * pod holds no others. Marking on every close would take somebody offline when they closed one of
             * two tabs.
             *
             * Known limitation, stated rather than hidden: another pod may still hold a connection for this
             * account, and this will mark them offline anyway. The presence key is refreshed by every ping, so
             * the remaining connection restores it within the ping interval. The visible symptom is a presence
             * dot that flickers off for up to thirty seconds — acceptable for a signal whose store is
             * documented as authoritative-and-ephemeral, and much better than the alternative of a global
             * connection count whose decrement is lost whenever a pod is killed.
             */
            presence.goOffline(principal);
            publishPresence(userId, false);
        }

        log.debug("Session {} closed with {}", connection.id(), status);
    }

    // ------------------------------------------------------------------ inbound

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        RealtimeConnection connection = connection(session);
        if (connection == null) {
            return;
        }
        framesIn.increment();

        /*
         * Size first, before parsing. A 10 MiB frame must not be handed to Jackson just to be rejected — the
         * container's buffer limit (set in RealtimeConfiguration) is the real bound, and this is the check
         * that produces a protocol-level answer instead of a transport-level one.
         *
         * Counted in UTF-8 bytes, not characters: the limit is a memory bound, and one emoji is four bytes.
         */
        if (message.getPayload().getBytes(java.nio.charset.StandardCharsets.UTF_8).length
                > config.maxFrameBytes()) {
            closeWith(session, Frames.MALFORMED, "FRAME_TOO_LARGE",
                    "Frames are limited to " + config.maxFrameBytes() + " bytes.");
            return;
        }

        if (!connection.tryConsumeFrame()) {
            closeWith(session, Frames.RATE_EXCEEDED, "RATE_LIMITED",
                    "Too many frames. Slow down and reconnect.");
            return;
        }

        Optional<JsonNode> parsed = frames.parse(message.getPayload());
        if (parsed.isEmpty()) {
            closeWith(session, Frames.MALFORMED, "MALFORMED_FRAME", "That is not a JSON object.");
            return;
        }
        JsonNode frame = parsed.get();

        Optional<Frames.Inbound> type = frames.type(frame);
        if (type.isEmpty()) {
            closeWith(session, Frames.MALFORMED, "UNKNOWN_FRAME_TYPE",
                    "Unknown or missing frame type.");
            return;
        }

        if (type.get() == Frames.Inbound.AUTH) {
            handleAuth(connection, frame);
            return;
        }

        if (!connection.isAuthenticated()) {
            // Everything except AUTH requires a principal. Closing rather than replying, because a client
            // sending frames before authenticating has misordered the handshake.
            closeWith(session, Frames.UNAUTHENTICATED, "UNAUTHENTICATED",
                    "Send AUTH before anything else.");
            return;
        }

        switch (type.get()) {
            case SUB -> handleSubscribe(connection, frame);
            case UNSUB -> handleUnsubscribe(connection, frame);
            case PING -> handlePing(connection);
            case MSG_SEND -> handleSend(connection, frame);
            case TYPING -> handleTyping(connection, frame);
            case READ -> handleRead(connection, frame);
            case AUTH -> { /* handled above */ }
        }
    }

    // ------------------------------------------------------------------ AUTH

    private void handleAuth(RealtimeConnection connection, JsonNode frame) {
        if (connection.isAuthenticated()) {
            // Re-authenticating on a live socket is refused rather than allowed to swap the principal.
            // Allowing it would mean a connection's identity — and therefore its subscriptions'
            // authorisation — could change under subscriptions that were granted to somebody else.
            connection.send(frames.error("ALREADY_AUTHENTICATED",
                    "This connection is already authenticated."));
            return;
        }

        Optional<String> token = frames.text(frame, "token");
        if (token.isEmpty()) {
            closeWith(connection, Frames.UNAUTHENTICATED, "UNAUTHENTICATED", "AUTH needs a token.");
            return;
        }

        // The same three steps, in the same order, as JwtAuthenticationFilter. Verify is a pure function of
        // the string and needs no request context, which is what makes it reusable here.
        Optional<JwtService.TokenClaims> claims = jwt.verify(token.get());
        if (claims.isEmpty()) {
            closeWith(connection, Frames.UNAUTHENTICATED, "UNAUTHENTICATED", "That token is not usable.");
            return;
        }
        if (revocations.isRevoked(claims.get().sessionId())) {
            closeWith(connection, Frames.UNAUTHENTICATED, "SESSION_REVOKED", "That session has ended.");
            return;
        }
        Optional<NexoraPrincipal> principal =
                principals.load(claims.get().userId(), claims.get().sessionId());
        if (principal.isEmpty()) {
            // The loader returns empty for a revoked, expired or deleted session — 401, never 403.
            closeWith(connection, Frames.UNAUTHENTICATED, "UNAUTHENTICATED", "That session has ended.");
            return;
        }

        NexoraPrincipal loaded = principal.get();

        /*
         * The per-account cap, checked after authentication because the account is not known before it.
         *
         * Refusing the newest connection rather than closing the oldest is deliberate: closing the oldest
         * would let an attacker with a stolen token evict the real owner's session repeatedly, and the owner
         * would see a connection that keeps dropping with no explanation.
         */
        if (registry.connectionsFor(loaded.userId()) >= config.maxConnectionsPerUser()) {
            refused.increment();
            closeWith(connection, Frames.TOO_MANY_CONNECTIONS, "TOO_MANY_CONNECTIONS",
                    "This account already has " + config.maxConnectionsPerUser() + " open connections.");
            return;
        }

        connection.authenticate(loaded, token.get());
        registry.attachUser(loaded.userId(), connection);
        authenticatedCounter.increment();

        // Connecting is a heartbeat. Without this, somebody appears offline until their first ping.
        presence.heartbeat(loaded);
        publishPresence(loaded.userId(), true);

        connection.send(frames.ready(clock.instant()));
        log.debug("Session {} authenticated as {}", connection.id(), loaded.userId());
    }

    // ------------------------------------------------------------------ SUB / UNSUB

    private void handleSubscribe(RealtimeConnection connection, JsonNode frame) {
        Optional<RealtimeChannel> channel = channelOf(connection, frame);
        if (channel.isEmpty()) {
            return;
        }
        RealtimeChannel target = channel.get();

        if (connection.isSubscribed(target.name())) {
            // Idempotent. A client that resubscribes after a reconnect it did not notice gets confirmation
            // rather than an error, because there is nothing wrong with the request.
            connection.send(frames.subscribed(target.name()));
            return;
        }

        if (connection.subscriptionCount() >= config.maxSubscriptionsPerConnection()) {
            connection.send(frames.error("TOO_MANY_SUBSCRIPTIONS",
                    "This connection is at its limit of " + config.maxSubscriptionsPerConnection()
                            + " subscriptions."));
            return;
        }

        if (!guard.permits(connection.principal(), target)) {
            // 4403 and no detail. See ChannelSubscriptionGuard: a refusal must tell a prober no more than a
            // refusal for something that does not exist.
            closeWith(connection, Frames.NOT_PERMITTED, "FORBIDDEN",
                    "You cannot subscribe to that channel.");
            return;
        }

        connection.addSubscription(target.name());
        registry.subscribe(target.name(), connection);
        connection.send(frames.subscribed(target.name()));
    }

    private void handleUnsubscribe(RealtimeConnection connection, JsonNode frame) {
        Optional<RealtimeChannel> channel = channelOf(connection, frame);
        if (channel.isEmpty()) {
            return;
        }
        String name = channel.get().name();

        // Unsubscribing from something you were not subscribed to is not an error, and is confirmed the same
        // way: the client's desired state has been reached either way, and an error here would make a
        // reconnect-and-tidy-up sequence noisy for no reason.
        connection.removeSubscription(name);
        registry.unsubscribe(name, connection);
        connection.send(frames.unsubscribed(name));
    }

    // ------------------------------------------------------------------ PING

    private void handlePing(RealtimeConnection connection) {
        NexoraPrincipal principal = connection.principal();
        if (principal != null) {
            // The client's keepalive doubles as the presence heartbeat, which is why the ping interval must
            // stay well under the presence TTL. One mechanism, not two: a separate presence ping would be a
            // second thing that can be missing while the connection looks fine.
            presence.heartbeat(principal);
        }
        connection.send(frames.pong());
    }

    // ------------------------------------------------------------------ MSG_SEND

    private void handleSend(RealtimeConnection connection, JsonNode frame) {
        NexoraPrincipal actor = connection.principal();
        if (!mayWrite(connection, actor, Permission.MESSAGING_MESSAGE_SEND_MEMBER)) {
            return;
        }

        Optional<RealtimeChannel> channel = channelOf(connection, frame);
        if (channel.isEmpty()) {
            return;
        }
        if (channel.get().kind() != RealtimeChannel.Kind.CONVERSATION) {
            connection.send(frames.error("VALIDATION_FAILED",
                    "MSG_SEND needs a conversation channel."));
            return;
        }

        String body = frames.text(frame, "body").orElse(null);
        String clientId = frames.text(frame, "clientId").orElse(null);

        /*
         * Note what is NOT read from the frame: senderId. The sender is always the connection's principal
         * (SYSTEM_ARCHITECTURE.md section 3, "Sender identity"), and the way that is enforced is by never
         * looking for one — a check that rejects a senderId field could be forgotten, whereas a value that is
         * never read cannot be honoured by accident.
         *
         * replyToMessageId and mediaAssetId are also not read, and that is a real gap rather than a decision:
         * both are supported by MessageService and the frame table in API_SPEC.md defines neither. Adding them
         * to the wire contract is a protocol change, so it belongs in the document first. A client needing
         * either uses the REST endpoint, which supports both.
         */
        try {
            MessageService.Sent sent = messages.send(actor, channel.get().id(), body, null, null, clientId);

            /*
             * The sender is answered directly rather than waiting for the bus.
             *
             * Two reasons. Latency: the fan-out arrives via the outbox drain, so echoing here is what makes
             * the sender's own bubble confirm immediately. And correctness: a message into a pending message
             * request raises no MessageSent event at all, so the bus would never deliver it — and the sender
             * must still be told it sent, because a message request is deliberately indistinguishable from a
             * delivered message from the sender's side.
             *
             * `delivered` is deliberately not surfaced. MessageService is explicit that the sender must not
             * learn they were filtered.
             */
            connection.send(frames.data("MSG", channel.get().name(), sent.message()));
        } catch (NexoraException e) {
            connection.send(frames.error(e.code().name(), e.getMessage()));
        } catch (RuntimeException e) {
            log.error("MSG_SEND failed on session {}", connection.id(), e);
            connection.send(frames.error(ErrorCode.INTERNAL_ERROR.name(),
                    "Something went wrong sending that."));
        }
    }

    // ------------------------------------------------------------------ TYPING

    private void handleTyping(RealtimeConnection connection, JsonNode frame) {
        NexoraPrincipal actor = connection.principal();
        if (!mayWrite(connection, actor, Permission.MESSAGING_TYPING_WRITE_OWN)) {
            return;
        }

        Optional<RealtimeChannel> channel = channelOf(connection, frame);
        if (channel.isEmpty() || channel.get().kind() != RealtimeChannel.Kind.CONVERSATION) {
            connection.send(frames.error("VALIDATION_FAILED", "TYPING needs a conversation channel."));
            return;
        }

        try {
            /*
             * The service applies the membership check and the caller's own TYPING_INDICATORS setting, and
             * returns whether a signal was actually written. Announcing regardless would defeat the setting:
             * the Redis key would correctly be absent while the frame told everybody anyway.
             *
             * The first version of this asked `presence.typing(actor, id).contains(actor.userId())` instead,
             * which can never be true — `typing` answers "who else is typing" and removes the caller by
             * construction. So no typing frame was ever published, and nothing failed: the send succeeded,
             * the key was written, and the only symptom was an indicator that never appeared. That is why
             * the suite asserts on a second socket receiving the frame rather than on the Redis key.
             */
            if (presence.startTyping(actor, channel.get().id())) {
                bus.publish(RealtimeNotice.of("TYPING", channel.get(), actor.userId(),
                        Map.of("userId", actor.userId().toString())));
            }
        } catch (NexoraException e) {
            connection.send(frames.error(e.code().name(), e.getMessage()));
        }
    }

    // ------------------------------------------------------------------ READ

    private void handleRead(RealtimeConnection connection, JsonNode frame) {
        NexoraPrincipal actor = connection.principal();
        if (!mayWrite(connection, actor, Permission.MESSAGING_RECEIPT_WRITE_OWN)) {
            return;
        }

        Optional<RealtimeChannel> channel = channelOf(connection, frame);
        if (channel.isEmpty() || channel.get().kind() != RealtimeChannel.Kind.CONVERSATION) {
            connection.send(frames.error("VALIDATION_FAILED", "READ needs a conversation channel."));
            return;
        }

        Optional<UUID> messageId = frames.text(frame, "messageId").flatMap(RealtimeGateway::parseUuid);
        if (messageId.isEmpty()) {
            connection.send(frames.error("VALIDATION_FAILED",
                    "READ needs the messageId that was read through."));
            return;
        }

        try {
            int written = receipts.markRead(actor, channel.get().id(), messageId.get());

            /*
             * Announced only when a receipt was actually written. `markRead` returns zero when the caller has
             * READ_RECEIPTS off — their own unread marker still advanced, which is their business, but nothing
             * may be told to anybody else. Publishing regardless would defeat the setting entirely, and it
             * would do so silently because the REST path would still look correct. Delivery independently
             * rechecks the current visible durable READ row for the exact through message and viewer.
             */
            if (written > 0) {
                bus.publish(RealtimeNotice.of("RECEIPT", channel.get(), actor.userId(), Map.of(
                        "messageId", messageId.get().toString(),
                        "userId", actor.userId().toString(),
                        "state", "READ")));
            }
        } catch (NexoraException e) {
            connection.send(frames.error(e.code().name(), e.getMessage()));
        }
    }

    // ------------------------------------------------------------------ helpers

    /**
     * The account-state and permission rungs, for a frame that writes.
     *
     * <p>Two answers rather than one, because they are different problems for the user. A suspended account is
     * told it is restricted; an account without the permission is told it lacks it. Collapsing them would make
     * a suspension look like a bug.
     */
    private boolean mayWrite(RealtimeConnection connection, NexoraPrincipal actor, String permission) {
        if (!actor.accountState().canWrite()) {
            connection.send(frames.error(ErrorCode.ACCOUNT_RESTRICTED.name(),
                    "This account cannot post or send messages right now."));
            return false;
        }
        if (!actor.hasPermission(permission)) {
            connection.send(frames.error(ErrorCode.FORBIDDEN.name(),
                    "You don't have permission to do that."));
            return false;
        }
        return true;
    }

    /** Reads and parses {@code ch}, closing with {@code 4400} when it is absent or unusable. */
    private Optional<RealtimeChannel> channelOf(RealtimeConnection connection, JsonNode frame) {
        Optional<String> raw = frames.text(frame, "ch");
        if (raw.isEmpty()) {
            closeWith(connection, Frames.MALFORMED, "MALFORMED_FRAME", "That frame needs a channel.");
            return Optional.empty();
        }
        Optional<RealtimeChannel> parsed = RealtimeChannel.parse(raw.get());
        if (parsed.isEmpty()) {
            closeWith(connection, Frames.MALFORMED, "MALFORMED_FRAME", "That is not a channel name.");
        }
        return parsed;
    }

    private void publishPresence(UUID userId, boolean online) {
        /*
         * Published to the subject's own presence channel. Subscription to it is authorised per viewer by
         * ChannelSubscriptionGuard against the subject's privacy settings, so the notice itself carries no
         * privacy decision. Current reciprocal online visibility, block and restriction are re-evaluated
         * once per viewer at delivery (RealtimeRestrictionFilter, applied by RealtimeSubscriber);
         * a previously granted subscription cannot retain a revoked permission.
         *
         * lastSeenAt is deliberately absent from an offline notice. SHOW_LAST_ACTIVE is a separate setting
         * from SHOW_ONLINE_STATUS and defaults to NO_ONE, so including a timestamp here would leak the
         * stricter of the two through the channel gated by the looser one.
         */
        bus.publish(RealtimeNotice.of("PRESENCE", RealtimeChannel.presence(userId), userId,
                Map.of("online", online)));
    }

    private static Optional<UUID> parseUuid(String raw) {
        try {
            return Optional.of(UUID.fromString(raw));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }

    static RealtimeConnection connection(WebSocketSession session) {
        Object found = session.getAttributes().get(CONNECTION);
        return found instanceof RealtimeConnection connection ? connection : null;
    }

    /** Sends a final ERROR frame and then closes, so the client learns why rather than inferring it. */
    private void closeWith(RealtimeConnection connection, CloseStatus status, String code, String message) {
        connection.send(frames.error(code, message));
        connection.close(status);
    }

    private void closeWith(WebSocketSession session, CloseStatus status, String code, String message) {
        RealtimeConnection connection = connection(session);
        if (connection != null) {
            closeWith(connection, status, code, message);
            return;
        }
        try {
            session.sendMessage(new TextMessage(frames.error(code, message)));
            session.close(status);
        } catch (Exception e) {
            log.debug("Could not refuse session {} cleanly: {}", session.getId(), e.toString());
        }
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        // A transport error means the socket is already unusable. Logged at debug because the overwhelming
        // majority are clients disappearing, which is normal and not worth a warning per mobile user entering
        // a lift.
        log.debug("Transport error on session {}: {}", session.getId(), exception.toString());
    }
}
