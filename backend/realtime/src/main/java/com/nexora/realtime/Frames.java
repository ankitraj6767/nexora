package com.nexora.realtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * The wire format: {@code {"t": ..., "ch": ..., "d": {...}}}.
 *
 * <p>Fixed by {@code docs/api/API_SPEC.md} §3. Raw JSON rather than STOMP or SockJS, because the vocabulary
 * is eleven frame types and a protocol layer would add weight and attack surface for nothing
 * ({@code SYSTEM_ARCHITECTURE.md} §3).
 *
 * <h2>Inbound parsing is deliberately lenient about extra fields and strict about everything else</h2>
 * Unlike the REST surface, which rejects unknown properties so that smuggling a {@code role} field is a
 * {@code 400} rather than a silently ignored one, this reads named fields out of a tree and ignores the rest.
 * The reason the REST rule does not apply is that there is nothing here to smuggle <em>into</em>: a frame is
 * never bound to a domain object, every value is read explicitly below, and the sender is always the
 * connection's principal — {@code SYSTEM_ARCHITECTURE.md} §3 is explicit that "a {@code senderId} in a frame
 * is rejected", which is implemented by never reading one.
 *
 * <p>What is strict: an unparseable frame, a missing or unknown {@code t}, and a {@code ch} that is not a
 * recognised channel all close the connection with {@code 4400}. Closing rather than replying with an error
 * frame is the documented behaviour, and it is the right one — a client sending frames this server cannot
 * parse is a client running against a different protocol version, and letting it continue produces a session
 * that appears connected and silently does nothing.
 */
@Component
public class Frames {

    /** Inbound frame types. Anything else is a {@code 4400}. */
    public enum Inbound {
        AUTH, SUB, UNSUB, PING, MSG_SEND, TYPING, READ
    }

    // ------------------------------------------------------------------ close codes
    // From docs/api/API_SPEC.md section 3. Application close codes are in the 4000-4999 range, which is
    // reserved for exactly this.

    /** Malformed frame: unparseable, unknown type, or an unusable channel. */
    public static final CloseStatus MALFORMED = new CloseStatus(4400, "malformed frame");
    /** Unauthenticated: no AUTH inside the deadline, a token that does not verify, or a revoked session. */
    public static final CloseStatus UNAUTHENTICATED = new CloseStatus(4401, "unauthenticated");
    /** Subscription not permitted. */
    public static final CloseStatus NOT_PERMITTED = new CloseStatus(4403, "subscription not permitted");
    /** Frame rate exceeded. */
    public static final CloseStatus RATE_EXCEEDED = new CloseStatus(4429, "frame rate exceeded");
    /**
     * Server restarting. {@code 1012} is the standard code and clients are expected to reconnect with
     * backoff, which is why it is not a 4xxx: a client library that knows nothing about Nexora still treats
     * it as retryable.
     */
    public static final CloseStatus RESTARTING = new CloseStatus(1012, "server restarting");
    /**
     * Too many connections. Also {@code 4429}: it is a rate control, and a client's correct response is the
     * same — back off rather than reconnect immediately.
     */
    public static final CloseStatus TOO_MANY_CONNECTIONS = new CloseStatus(4429, "too many connections");

    private final ObjectMapper json;

    public Frames(ObjectMapper json) {
        this.json = json;
    }

    // ------------------------------------------------------------------ inbound

    /** Parses a text frame, or empty when it is not JSON at all. */
    public Optional<JsonNode> parse(String payload) {
        try {
            JsonNode node = json.readTree(payload);
            return node != null && node.isObject() ? Optional.of(node) : Optional.empty();
        } catch (Exception e) {
            return Optional.empty();
        }
    }

    /** The frame's type, or empty when it is absent or not one this server speaks. */
    public Optional<Inbound> type(JsonNode frame) {
        JsonNode t = frame.get("t");
        if (t == null || !t.isTextual()) {
            return Optional.empty();
        }
        try {
            return Optional.of(Inbound.valueOf(t.asText()));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }

    /** A required string field, or empty when absent, null, non-textual or blank. */
    public Optional<String> text(JsonNode frame, String field) {
        JsonNode node = frame.get(field);
        if (node == null || !node.isTextual() || node.asText().isBlank()) {
            return Optional.empty();
        }
        return Optional.of(node.asText());
    }

    // ------------------------------------------------------------------ outbound

    public String ready(Instant serverTime) {
        // serverTime is here so a client can compute its clock skew, which is what makes a locally
        // rendered "sent 2 minutes ago" agree with the server's timestamps.
        return write(envelope("READY", null, null, Map.of("serverTime", serverTime.toString())));
    }

    public String subscribed(String channel) {
        return write(envelope("SUBBED", channel, null, null));
    }

    public String unsubscribed(String channel) {
        return write(envelope("UNSUBBED", channel, null, null));
    }

    public String pong() {
        return write(envelope("PONG", null, null, null));
    }

    /** A data frame: {@code {"t":..., "ch":..., "d":{...}}}. */
    public String data(String type, String channel, Object payload) {
        return write(envelope(type, channel, payload, null));
    }

    /**
     * An error frame.
     *
     * <p>{@code code} is a stable token a client can branch on; {@code message} is for a human reading a log.
     * A client must never parse the message — that is what the code is for, and it is why every error here
     * carries one.
     */
    public String error(String code, String message) {
        Map<String, Object> frame = new LinkedHashMap<>();
        frame.put("t", "ERROR");
        frame.put("code", code);
        frame.put("message", message);
        return write(frame);
    }

    // ------------------------------------------------------------------ internals

    /**
     * Builds the envelope, omitting absent members.
     *
     * <p>A {@code LinkedHashMap} rather than a record, so {@code d} can be either an arbitrary projection
     * (a {@code MessageView}) or a small map, and so nulls are dropped here rather than relying on the
     * serialiser's inclusion setting — this module shares {@code platform}'s {@code ObjectMapper} and must not
     * depend on a global Jackson setting for its wire format to be correct.
     */
    private static Map<String, Object> envelope(String type, String channel, Object payload,
                                                Map<String, Object> extra) {
        Map<String, Object> frame = new LinkedHashMap<>();
        frame.put("t", type);
        if (channel != null) {
            frame.put("ch", channel);
        }
        if (payload != null) {
            frame.put("d", payload);
        }
        if (extra != null) {
            frame.putAll(extra);
        }
        return frame;
    }

    private String write(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception e) {
            // Cannot happen for the shapes above, and if it somehow does, an error frame the client can act
            // on beats an exception propagating into the send loop and killing an otherwise healthy socket.
            return "{\"t\":\"ERROR\",\"code\":\"INTERNAL_ERROR\",\"message\":\"Could not encode the frame.\"}";
        }
    }
}
