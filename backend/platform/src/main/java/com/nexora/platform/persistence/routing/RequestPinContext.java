package com.nexora.platform.persistence.routing;

import com.nexora.platform.persistence.routing.ReadRoutingPolicy.PinState;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.web.RequestContext;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.function.Function;

/**
 * The per-request half of read-your-writes: whether this request has written, and who "this principal" is.
 *
 * <p>State lives in a request attribute, so it dies with the request and never leaks to the next one on a pooled
 * or virtual thread. "On a request thread" means {@link RequestContextHolder} has attributes, which Spring MVC sets
 * for the servlet thread and nothing else sets — schedulers, workers, {@code @Async} executors and the realtime
 * gateway's socket callbacks are all "not a request", and so always read from the primary.
 *
 * <h2>Principal keys</h2>
 * Up to two, and a write pins both:
 * <ul>
 *   <li>{@code u:<userId>} for an authenticated caller;</li>
 *   <li>{@code d:<sha256(deviceId)>} when the client sent {@code X-Nexora-Device-Id} (the mobile apps and the web
 *       BFF do). This is what carries read-your-writes across sign-in: the request that creates the session is
 *       anonymous, the next one is not, and the device is the thing both have in common.</li>
 * </ul>
 * The device id is hashed because it is an identifier the key would otherwise copy into Redis; a hash is enough
 * to match it. Both inputs are client-influenced and neither is authorisation — the worst a forged value can do is
 * send some reads to the primary.
 */
final class RequestPinContext {

    static final String ATTRIBUTE = RequestPinContext.class.getName() + ".state";

    private RequestPinContext() {
    }

    /** Mutable per-request state. Only touched from the request thread. */
    static final class State {
        boolean pinned;
        List<String> lookedUpKeys;
        PinState lookedUp;
    }

    static boolean onRequestThread() {
        return RequestContextHolder.getRequestAttributes() != null;
    }

    static boolean isPinned() {
        State state = state(false);
        return state != null && state.pinned;
    }

    /** Pins the rest of this request to the primary. A no-op off a request thread. */
    static void markPinned() {
        State state = state(true);
        if (state != null) {
            state.pinned = true;
        }
    }

    /**
     * The principal's pin state, asked of the store at most once per request per set of keys.
     *
     * <p>Cached because a page render may open a dozen read-only transactions and each would otherwise be a Redis
     * round trip. Re-asked if the keys change mid-request (a sign-in handler that sets the principal).
     */
    static PinState principalPin(Function<List<String>, PinState> lookup) {
        List<String> keys = principalKeys();
        State state = state(true);
        if (state == null) {
            return lookup.apply(keys);
        }
        if (state.lookedUp == null || !keys.equals(state.lookedUpKeys)) {
            state.lookedUpKeys = keys;
            state.lookedUp = lookup.apply(keys);
        }
        return state.lookedUp;
    }

    /** Forgets the cached lookup, after this request pins. */
    static void forgetLookup() {
        State state = state(false);
        if (state != null) {
            state.lookedUp = null;
            state.lookedUpKeys = null;
        }
    }

    static List<String> principalKeys() {
        List<String> keys = new ArrayList<>(2);
        NexoraPrincipal principal = CurrentPrincipal.get();
        if (!principal.isAnonymous() && principal.userId() != null) {
            keys.add("u:" + principal.userId());
        }
        RequestContext.deviceId()
                .filter(id -> !id.isBlank())
                .ifPresent(id -> keys.add("d:" + hash(id)));
        return List.copyOf(keys);
    }

    private static State state(boolean create) {
        RequestAttributes attributes = RequestContextHolder.getRequestAttributes();
        if (attributes == null) {
            return null;
        }
        Object existing = attributes.getAttribute(ATTRIBUTE, RequestAttributes.SCOPE_REQUEST);
        if (existing instanceof State state) {
            return state;
        }
        if (!create) {
            return null;
        }
        State state = new State();
        attributes.setAttribute(ATTRIBUTE, state, RequestAttributes.SCOPE_REQUEST);
        return state;
    }

    static String hash(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            // 16 bytes is ample to keep two devices' pins apart; the key is not a security boundary.
            return Base64.getUrlEncoder().withoutPadding().encodeToString(java.util.Arrays.copyOf(digest, 16));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by the JCA specification", e);
        }
    }
}
