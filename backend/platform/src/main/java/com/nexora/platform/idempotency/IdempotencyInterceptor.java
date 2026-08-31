package com.nexora.platform.idempotency;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.FrameworkOwnedHandlers;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.web.RequestContext;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.lang.NonNull;
import org.springframework.stereotype.Component;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/**
 * Makes {@code Idempotency-Key} mean something.
 *
 * <h2>Why this exists</h2>
 * {@link IdempotencyStore}, {@link IdempotencyScope}, both store implementations, their contract tests, the
 * {@code Idempotency-Key} header constant, its CORS allow-list entry and both error codes with copy in both
 * language bundles were all already present — and **nothing called any of it**. A client could send the
 * header and it was ignored, which is worse than not offering it: a mobile client retrying a queued post
 * after a connection came back would silently create a second post.
 *
 * <p>That is the concrete motivation. A durable offline outbox cannot be built honestly without a
 * server-side dedupe, because the ambiguous case — the request arrived and the response was lost — is
 * exactly the case an outbox retries.
 *
 * <h2>Opt-in, per request, by the client</h2>
 * There is no server-side list of "idempotent routes". Any mutating request may carry a key, and one that
 * does gets the guarantee. That is the right shape because only the client knows whether it intends to
 * retry: the same {@code POST /posts} is a fresh compose when a person taps Post, and a retry when an
 * outbox drains, and the server cannot tell those apart from the payload.
 *
 * <h2>Where it sits in the ladder</h2>
 * Registered <em>after</em> {@code AuthorizationInterceptor}, which matters twice. A reservation is never
 * burned on a request that is about to be refused for authentication, permission or account state. And the
 * actor id — which {@link IdempotencyScope} requires, so that two clients both choosing the key
 * {@code "1"} cannot read each other's stored responses — is only known once authentication has run.
 *
 * <h2>What is deliberately not attempted</h2>
 * Anonymous requests get no idempotency, because there is no stable identity to scope an entry to and
 * scoping by address would let everybody behind one NAT share entries. A request the buffering filter
 * declined — no {@code Content-Length}, or a body above its cap — also gets none, rather than being
 * fingerprinted over a truncated body that does not describe it. In both cases the request proceeds
 * normally; the header is simply not honoured, which is the pre-existing behaviour.
 */
@Component
public class IdempotencyInterceptor implements HandlerInterceptor {

    private static final Logger log = LoggerFactory.getLogger(IdempotencyInterceptor.class);

    /** Request attribute holding the claimed scope between {@code preHandle} and {@code afterCompletion}. */
    private static final String SCOPE_ATTRIBUTE = "nexora.idempotency.scope";

    /** Methods eligible for a key. Mirrors {@link IdempotencyBuffering}. */
    private static final Set<String> MUTATING_METHODS = Set.of("POST", "PUT", "PATCH", "DELETE");

    private final IdempotencyStore store;
    private final ObjectMapper json;
    private final MeterRegistry meterRegistry;

    public IdempotencyInterceptor(IdempotencyStore store, ObjectMapper json, MeterRegistry meterRegistry) {
        this.store = store;
        this.json = json;
        this.meterRegistry = meterRegistry;
    }

    @Override
    public boolean preHandle(@NonNull HttpServletRequest request,
                             @NonNull HttpServletResponse response,
                             @NonNull Object handler) throws IOException {

        if (!(handler instanceof HandlerMethod handlerMethod)) {
            return true;
        }
        if (FrameworkOwnedHandlers.isFrameworkOwned(handlerMethod.getBeanType())) {
            return true;
        }

        String rawKey = request.getHeader(RequestContext.HEADER_IDEMPOTENCY_KEY);
        if (rawKey == null || rawKey.isBlank()) {
            return true;
        }
        if (!MUTATING_METHODS.contains(request.getMethod().toUpperCase(Locale.ROOT))) {
            // A key on a GET is meaningless rather than wrong: the request has no side effect to
            // deduplicate. Ignored rather than refused, so a client that attaches the header uniformly is
            // not punished for it.
            return true;
        }

        NexoraPrincipal principal = CurrentPrincipal.get();
        if (principal.isAnonymous()) {
            record("anonymous", "SKIPPED");
            return true;
        }

        Object buffered = request.getAttribute(IdempotencyBuffering.BODY_ATTRIBUTE);
        if (buffered == null && request.getContentLength() > 0) {
            // The filter declined to buffer, so a fingerprint would not describe this request.
            record("unbuffered", "SKIPPED");
            return true;
        }
        String body = buffered instanceof String text ? text : "";

        String route = routeOf(request);
        IdempotencyScope scope;
        try {
            scope = new IdempotencyScope(principal.userId(), route, rawKey);
        } catch (IllegalArgumentException e) {
            // The scope's constructor enforces the key's shape and throws IllegalArgumentException, which
            // would otherwise be funnelled into a 500. A malformed key is the client's mistake, so it is
            // reported as one.
            record("malformedKey", "REJECTED");
            throw new NexoraException(ErrorCode.VALIDATION_FAILED, e.getMessage());
        }

        String fingerprint = IdempotencyScope.fingerprint(request.getMethod(), route, body);

        IdempotencyStore.Reservation reservation;
        try {
            reservation = store.reserve(scope, fingerprint);
        } catch (IdempotencyStore.StoreUnavailableException e) {
            // Fails closed by design: if the guarantee cannot be made, the operation must not run. See
            // IdempotencyStore's class javadoc — a network wobble is both what produced the retry and what
            // took Redis away, so proceeding unprotected is at its most dangerous exactly here.
            log.warn("Idempotency store unavailable for route={}", route, e);
            record("storeUnavailable", "REFUSED");
            throw new NexoraException(ErrorCode.IDEMPOTENCY_UNAVAILABLE);
        }

        switch (reservation.outcome()) {
            case PROCEED -> {
                request.setAttribute(SCOPE_ATTRIBUTE, scope);
                record("proceed", "ALLOWED");
                return true;
            }
            case REPLAY -> {
                writeReplay(response, reservation.storedResponse().orElse(""));
                record("replay", "REPLAYED");
                return false;
            }
            case IN_PROGRESS -> {
                // The first attempt is still running. Neither executing nor replaying is available, so the
                // client is told to try again — which is what its retry logic is for.
                record("inProgress", "REFUSED");
                response.setHeader(HttpHeaders.RETRY_AFTER, "1");
                throw new NexoraException(ErrorCode.IDEMPOTENCY_UNAVAILABLE);
            }
            case MISMATCH -> {
                record("mismatch", "REFUSED");
                throw new NexoraException(ErrorCode.IDEMPOTENCY_KEY_REUSED);
            }
        }
        return true;
    }

    /**
     * Records the response, or releases the claim.
     *
     * <p>{@code afterCompletion} rather than {@code postHandle}, because a handler that threw still needs
     * the claim released — and {@code postHandle} does not run in that case. Leaving a claim behind would
     * turn one failed request into a minute of {@code IN_PROGRESS} for that client, which is precisely the
     * situation idempotency was supposed to improve.
     */
    @Override
    public void afterCompletion(@NonNull HttpServletRequest request,
                                @NonNull HttpServletResponse response,
                                @NonNull Object handler,
                                Exception ex) {

        Object attribute = request.getAttribute(SCOPE_ATTRIBUTE);
        if (!(attribute instanceof IdempotencyScope scope)) {
            return;
        }
        request.removeAttribute(SCOPE_ATTRIBUTE);

        int status = response.getStatus();
        boolean succeeded = ex == null && status >= 200 && status < 300;

        if (!succeeded) {
            // Only successes are worth replaying. Storing a failure would mean a retry is answered with the
            // same failure for 24 hours, when the whole point of retrying is that conditions may have
            // changed.
            store.abandon(scope);
            record("abandon", String.valueOf(status));
            return;
        }

        store.complete(scope, envelope(status, capturedBody(response)));
        record("complete", String.valueOf(status));
    }

    /**
     * Reads the body the buffering filter captured.
     *
     * <p>Returns an empty string when there is nothing to capture — a {@code 204}, for instance — which
     * replays correctly as an empty body.
     */
    private String capturedBody(HttpServletResponse response) {
        org.springframework.web.util.ContentCachingResponseWrapper wrapper =
                org.springframework.web.util.WebUtils.getNativeResponse(
                        response, org.springframework.web.util.ContentCachingResponseWrapper.class);
        if (wrapper == null) {
            return "";
        }
        return new String(wrapper.getContentAsByteArray(), StandardCharsets.UTF_8);
    }

    /**
     * Wraps the status and body together for storage.
     *
     * <p>{@link IdempotencyStore#complete} takes only a body, so a replay would otherwise lose the status —
     * a {@code POST /posts} that answered {@code 201} would replay as {@code 200}, and a client that
     * branches on the status would treat its own successful retry as something else. The envelope is an
     * implementation detail of this interceptor and never reaches a client.
     */
    private String envelope(int status, String body) {
        ObjectNode node = json.createObjectNode();
        node.put("status", status);
        node.put("body", body);
        return node.toString();
    }

    private void writeReplay(HttpServletResponse response, String stored) throws IOException {
        int status = 200;
        String body = stored;
        try {
            var node = json.readTree(stored);
            if (node != null && node.has("status") && node.has("body")) {
                status = node.get("status").asInt(200);
                body = node.get("body").asText("");
            }
        } catch (Exception e) {
            // An entry written by an older build, or by something other than this interceptor. Serving it
            // verbatim with a 200 is better than failing a request whose work has already been done.
            log.debug("Idempotency replay entry was not an envelope; serving verbatim");
        }

        response.setStatus(status);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        // Announced so a client — and anybody reading a HAR file — can tell a replay from a fresh
        // execution. Without it a duplicate-tap bug and a working dedupe look identical from outside.
        response.setHeader("Idempotency-Replayed", "true");
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        if (!body.isEmpty()) {
            response.getWriter().write(body);
        }
    }

    /** The matched route template, so two different routes cannot share an entry. */
    private static String routeOf(HttpServletRequest request) {
        Object template = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
        return Optional.ofNullable(template instanceof String pattern ? pattern : null)
                .orElseGet(request::getRequestURI);
    }

    private void record(String stage, String outcome) {
        Counter.builder("nexora_idempotency_decisions_total")
                .tag("stage", stage)
                .tag("outcome", outcome)
                .register(meterRegistry)
                .increment();
    }
}
