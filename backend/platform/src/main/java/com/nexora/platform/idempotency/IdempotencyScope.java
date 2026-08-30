package com.nexora.platform.idempotency;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;
import java.util.UUID;

/**
 * The identity of a retryable operation: {@code {actorId, route, key}}.
 *
 * <h2>Why the actor and the route are part of the identity</h2>
 * A client-supplied {@code Idempotency-Key} is an arbitrary string chosen by whoever sent it, so on its
 * own it is not a namespace — it is a guess. Two consequences if the key were used alone.
 *
 * <p><b>Cross-account collision.</b> Two clients that both use {@code "1"}, or both derive a key from a
 * local row id, would share an entry. The second one to arrive would be served the first one's stored
 * response, which is a disclosure of another account's data through a header. Including the actor makes
 * that unreachable.
 *
 * <p><b>Cross-route replay.</b> The same key reused against a different endpoint would collide, so a
 * {@code POST /posts} could be answered with the stored result of a {@code POST /reports}. Including the
 * route confines an entry to the operation it was created for.
 *
 * <h2>Why the fingerprint is separate from the scope</h2>
 * The scope answers "is this the same operation?" and the fingerprint answers "is it the same request?".
 * Keeping them apart is what lets the store distinguish a genuine retry — same scope, same fingerprint,
 * so replay the stored response — from a client bug or an attack, where the same key carries a different
 * body and the correct answer is to refuse rather than to replay something that does not match what was
 * asked for.
 */
public record IdempotencyScope(UUID actorId, String route, String key) {

    /**
     * Bound on the client-supplied key.
     *
     * <p>Long enough for a UUID or a ULID with room to spare, short enough that the key cannot be used
     * as free storage. Unbounded here would mean an attacker choosing how many bytes of Redis each
     * request costs.
     */
    private static final int MAX_KEY_LENGTH = 128;
    private static final int MIN_KEY_LENGTH = 8;

    public IdempotencyScope {
        if (actorId == null) {
            // Anonymous callers get no idempotency. There is no stable identity to scope an entry to,
            // and scoping by IP would let anybody behind the same NAT read each other's responses.
            throw new IllegalArgumentException("An idempotent operation needs an authenticated actor");
        }
        if (route == null || route.isBlank()) {
            throw new IllegalArgumentException("route is required");
        }
        key = validateKey(key);
    }

    /**
     * Validates the client's key.
     *
     * <p>The character set is deliberately narrow. The key ends up inside a Redis key, and although the
     * composition below is length-prefixed and could tolerate anything, a key containing a newline or a
     * control character is far more likely to be a probe than a real client — and a permissive rule here
     * is one somebody later relies on when building a key by concatenation.
     *
     * <p>A minimum length is enforced because a one-character key is not a unique identifier; accepting
     * it invites a client to send {@code "1"} for every request and then be surprised by replays.
     */
    private static String validateKey(String candidate) {
        if (candidate == null || candidate.isBlank()) {
            throw new IllegalArgumentException("Idempotency-Key must not be blank");
        }
        String trimmed = candidate.trim();
        if (trimmed.length() < MIN_KEY_LENGTH) {
            throw new IllegalArgumentException(
                    "Idempotency-Key must be at least " + MIN_KEY_LENGTH + " characters");
        }
        if (trimmed.length() > MAX_KEY_LENGTH) {
            throw new IllegalArgumentException(
                    "Idempotency-Key must be at most " + MAX_KEY_LENGTH + " characters");
        }
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            boolean allowed = (c >= 'a' && c <= 'z')
                    || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9')
                    || c == '-' || c == '_' || c == ':' || c == '.';
            if (!allowed) {
                throw new IllegalArgumentException(
                        "Idempotency-Key may contain only letters, digits, '-', '_', ':' and '.'");
            }
        }
        return trimmed;
    }

    /**
     * The Redis key for this scope.
     *
     * <p>Hashed rather than concatenated. The route and the client key are both variable-length, so a
     * plain join is ambiguous — {@code route="a", key="b:c"} and {@code route="a:b", key="c"} would
     * produce the same string, and that is a cross-route collision of exactly the kind the scope exists
     * to prevent. Hashing a length-prefixed encoding removes the ambiguity and also keeps the key a
     * fixed size regardless of how long a route or a client key is.
     */
    public String storageKey() {
        String canonical = length(actorId.toString()) + length(route.toLowerCase(Locale.ROOT)) + length(key);
        return "nexora:v1:idem:" + sha256Hex(canonical);
    }

    private static String length(String value) {
        return value.length() + ":" + value + "|";
    }

    /**
     * A fingerprint of the request, used to tell a retry from a reused key.
     *
     * <p>Hashed rather than stored, for two reasons. A request body can be large, and it can contain the
     * text of a private message — so keeping it in Redis for the entry's lifetime would put user content
     * somewhere it does not need to be, with a different retention story from the database.
     */
    public static String fingerprint(String method, String route, String body) {
        return sha256Hex(length(method == null ? "" : method.toUpperCase(Locale.ROOT))
                + length(route == null ? "" : route)
                + length(body == null ? "" : body));
    }

    private static String sha256Hex(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            // SHA-256 is required of every JVM. Unreachable.
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }

    /** Never prints the key: it is client-chosen and may embed something the client considered private. */
    @Override
    public String toString() {
        return "IdempotencyScope[actor=%s, route=%s]".formatted(actorId, route);
    }
}
