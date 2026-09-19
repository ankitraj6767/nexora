package com.nexora.platform.idempotency;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.web.RequestContext;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerMapping;
import org.springframework.web.util.ContentCachingResponseWrapper;

import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Tests for {@link IdempotencyInterceptor}.
 *
 * <p>The behaviour under test is the reason a mobile client can safely retry a queued post. Before this
 * interceptor existed, {@code Idempotency-Key} was accepted by CORS, had a header constant, had two error
 * codes with copy in two languages, and was <em>ignored</em> — so a retry after a lost response created a
 * second post. Each test below pins one of the four store outcomes onto the HTTP answer the store's own
 * documentation prescribes.
 */
@DisplayName("IdempotencyInterceptor")
class IdempotencyInterceptorTest {

    private static final String ROUTE = "/api/v1/posts";
    private static final String KEY = "post-01J8Z3QK7X9ABCDEF";

    private IdempotencyInterceptor interceptor;
    private IdempotencyStore store;
    private HandlerMethod handlerMethod;
    private UUID actorId;

    @BeforeEach
    void setUp() throws NoSuchMethodException {
        store = new InMemoryIdempotencyStore(Clock.fixed(Instant.parse("2026-08-31T12:00:00Z"), ZoneOffset.UTC));
        interceptor = new IdempotencyInterceptor(store, new ObjectMapper(), new SimpleMeterRegistry());
        handlerMethod = new HandlerMethod(new DummyController(), DummyController.class.getMethod("create"));
        actorId = UUID.randomUUID();
        signIn(actorId);
    }

    @AfterEach
    void tearDown() {
        CurrentPrincipal.clear();
    }

    // ------------------------------------------------------------------ happy path

    @Nested
    @DisplayName("a key that has not been seen")
    class FirstUse {

        @Test
        @DisplayName("proceeds to the handler")
        void proceeds() throws IOException {
            MockHttpServletRequest request = post("{\"body\":\"hello\"}", KEY);
            MockHttpServletResponse response = new MockHttpServletResponse();

            assertThat(interceptor.preHandle(request, response, handlerMethod)).isTrue();
        }

        @Test
        @DisplayName("stores the response so an identical retry is replayed rather than re-executed")
        void replaysOnRetry() throws IOException {
            // First attempt: runs, and the response is recorded.
            MockHttpServletRequest first = post("{\"body\":\"hello\"}", KEY);
            ContentCachingResponseWrapper firstResponse =
                    new ContentCachingResponseWrapper(new MockHttpServletResponse());
            assertThat(interceptor.preHandle(first, firstResponse, handlerMethod)).isTrue();
            firstResponse.setStatus(201);
            firstResponse.getWriter().write("{\"id\":\"p1\"}");
            firstResponse.getWriter().flush();
            interceptor.afterCompletion(first, firstResponse, handlerMethod, null);

            // Second attempt: same actor, same route, same key, same body.
            MockHttpServletRequest second = post("{\"body\":\"hello\"}", KEY);
            MockHttpServletResponse secondResponse = new MockHttpServletResponse();

            boolean proceed = interceptor.preHandle(second, secondResponse, handlerMethod);

            // The whole point: the handler is not reached, and the client gets the original answer with
            // its original status. A 200 here would make a client that branches on 201 mishandle its own
            // successful retry.
            assertThat(proceed).isFalse();
            assertThat(secondResponse.getStatus()).isEqualTo(201);
            assertThat(secondResponse.getContentAsString()).isEqualTo("{\"id\":\"p1\"}");
            assertThat(secondResponse.getHeader("Idempotency-Replayed")).isEqualTo("true");
        }
    }

    // ------------------------------------------------------------------ refusals

    @Nested
    @DisplayName("a key reused with a different body")
    class Mismatch {

        @Test
        @DisplayName("is a 409, not a second execution and not a replay")
        void refuses() throws IOException {
            MockHttpServletRequest first = post("{\"body\":\"hello\"}", KEY);
            ContentCachingResponseWrapper firstResponse =
                    new ContentCachingResponseWrapper(new MockHttpServletResponse());
            interceptor.preHandle(first, firstResponse, handlerMethod);
            firstResponse.setStatus(201);
            interceptor.afterCompletion(first, firstResponse, handlerMethod, null);

            MockHttpServletRequest second = post("{\"body\":\"something else\"}", KEY);

            // Executing would mean the key gave no protection; replaying would answer a question that was
            // not asked. Both are wrong, so it refuses.
            assertThatThrownBy(() ->
                    interceptor.preHandle(second, new MockHttpServletResponse(), handlerMethod))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.IDEMPOTENCY_KEY_REUSED);
        }
    }

    @Nested
    @DisplayName("a key held by a request still in flight")
    class InProgress {

        @Test
        @DisplayName("is refused with a Retry-After rather than executed twice")
        void refuses() throws IOException {
            MockHttpServletRequest first = post("{\"body\":\"hello\"}", KEY);
            // Claimed and deliberately never completed — the shape of a double-tap, where the second
            // request arrives before the first has answered.
            interceptor.preHandle(first, new MockHttpServletResponse(), handlerMethod);

            MockHttpServletRequest second = post("{\"body\":\"hello\"}", KEY);
            MockHttpServletResponse secondResponse = new MockHttpServletResponse();

            assertThatThrownBy(() -> interceptor.preHandle(second, secondResponse, handlerMethod))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.IDEMPOTENCY_UNAVAILABLE);
            assertThat(secondResponse.getHeader("Retry-After")).isEqualTo("1");
        }
    }

    @Nested
    @DisplayName("a malformed key")
    class MalformedKey {

        @Test
        @DisplayName("is a validation failure, not a 500")
        void tooShort() {
            // IdempotencyScope throws IllegalArgumentException for a key under 8 characters, which would
            // otherwise be funnelled into INTERNAL_ERROR and blamed on the server.
            MockHttpServletRequest request = post("{}", "abc");

            assertThatThrownBy(() ->
                    interceptor.preHandle(request, new MockHttpServletResponse(), handlerMethod))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.VALIDATION_FAILED);
        }

        @Test
        @DisplayName("with illegal characters is also a validation failure")
        void illegalCharacters() {
            MockHttpServletRequest request = post("{}", "has spaces and\nnewlines");

            assertThatThrownBy(() ->
                    interceptor.preHandle(request, new MockHttpServletResponse(), handlerMethod))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.VALIDATION_FAILED);
        }
    }

    // ------------------------------------------------------------------ scope isolation

    @Nested
    @DisplayName("scope isolation")
    class Isolation {

        @Test
        @DisplayName("the same key from a different account is a different operation")
        void differentActor() throws IOException {
            MockHttpServletRequest first = post("{\"body\":\"hello\"}", KEY);
            ContentCachingResponseWrapper firstResponse =
                    new ContentCachingResponseWrapper(new MockHttpServletResponse());
            interceptor.preHandle(first, firstResponse, handlerMethod);
            firstResponse.setStatus(201);
            firstResponse.getWriter().write("{\"id\":\"mine\"}");
            firstResponse.getWriter().flush();
            interceptor.afterCompletion(first, firstResponse, handlerMethod, null);

            // Two clients both choosing the key "1" — or both deriving one from a local row id — must not
            // share an entry, or the second is served the first one's response. That is a disclosure of
            // another account's data through a header.
            signIn(UUID.randomUUID());
            MockHttpServletRequest other = post("{\"body\":\"hello\"}", KEY);
            MockHttpServletResponse otherResponse = new MockHttpServletResponse();

            assertThat(interceptor.preHandle(other, otherResponse, handlerMethod)).isTrue();
            assertThat(otherResponse.getContentAsString()).isEmpty();
        }

        @Test
        @DisplayName("the same key on a different route is a different operation")
        void differentRoute() throws IOException {
            MockHttpServletRequest first = post("{\"body\":\"hello\"}", KEY);
            ContentCachingResponseWrapper firstResponse =
                    new ContentCachingResponseWrapper(new MockHttpServletResponse());
            interceptor.preHandle(first, firstResponse, handlerMethod);
            firstResponse.setStatus(201);
            interceptor.afterCompletion(first, firstResponse, handlerMethod, null);

            // Otherwise a POST /reports could be answered with the stored result of a POST /posts.
            MockHttpServletRequest other = post("{\"body\":\"hello\"}", KEY);
            other.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, "/api/v1/reports");

            assertThat(interceptor.preHandle(other, new MockHttpServletResponse(), handlerMethod)).isTrue();
        }
    }

    // ------------------------------------------------------------------ when it does nothing

    @Nested
    @DisplayName("declines to apply")
    class Skips {

        @Test
        @DisplayName("with no key at all")
        void noKey() throws IOException {
            MockHttpServletRequest request = post("{\"body\":\"hello\"}", null);
            assertThat(interceptor.preHandle(request, new MockHttpServletResponse(), handlerMethod)).isTrue();
        }

        @Test
        @DisplayName("on a safe method, where there is no side effect to deduplicate")
        void safeMethod() throws IOException {
            MockHttpServletRequest request = post("", KEY);
            request.setMethod("GET");
            // Ignored rather than refused, so a client that attaches the header uniformly is not punished.
            assertThat(interceptor.preHandle(request, new MockHttpServletResponse(), handlerMethod)).isTrue();
        }

        @Test
        @DisplayName("for an anonymous caller, who has no identity to scope an entry to")
        void anonymous() throws IOException {
            CurrentPrincipal.clear();
            MockHttpServletRequest request = post("{}", KEY);
            assertThat(interceptor.preHandle(request, new MockHttpServletResponse(), handlerMethod)).isTrue();
        }

        @Test
        @DisplayName("when the body was too large to buffer, so a fingerprint would not describe it")
        void unbuffered() throws IOException {
            MockHttpServletRequest request = new MockHttpServletRequest("POST", ROUTE);
            request.addHeader(RequestContext.HEADER_IDEMPOTENCY_KEY, KEY);
            request.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, ROUTE);
            // A body present but no buffered attribute is exactly what the filter leaves behind when it
            // declines. Proceeding unprotected is the pre-existing behaviour; fingerprinting a truncated
            // body would be worse than not trying.
            request.setContent("{\"body\":\"enormous\"}".getBytes());

            assertThat(interceptor.preHandle(request, new MockHttpServletResponse(), handlerMethod)).isTrue();
        }
    }

    // ------------------------------------------------------------------ claim release

    @Nested
    @DisplayName("a failed request")
    class Failure {

        @Test
        @DisplayName("releases the claim, so a retry is not told the first is still running")
        void abandons() throws IOException {
            MockHttpServletRequest first = post("{\"body\":\"hello\"}", KEY);
            MockHttpServletResponse firstResponse = new MockHttpServletResponse();
            interceptor.preHandle(first, firstResponse, handlerMethod);

            // The handler failed. Without abandon() the key stays claimed for its whole TTL and every
            // retry is answered IN_PROGRESS — turning one failure into minutes of outage for that client,
            // which is the situation idempotency was supposed to improve.
            firstResponse.setStatus(500);
            interceptor.afterCompletion(first, firstResponse, handlerMethod, new RuntimeException("boom"));

            MockHttpServletRequest retry = post("{\"body\":\"hello\"}", KEY);
            assertThat(interceptor.preHandle(retry, new MockHttpServletResponse(), handlerMethod)).isTrue();
        }

        @Test
        @DisplayName("is not stored, so a retry gets a fresh attempt rather than the old error")
        void doesNotStoreErrors() throws IOException {
            MockHttpServletRequest first = post("{\"body\":\"hello\"}", KEY);
            ContentCachingResponseWrapper firstResponse =
                    new ContentCachingResponseWrapper(new MockHttpServletResponse());
            interceptor.preHandle(first, firstResponse, handlerMethod);
            firstResponse.setStatus(422);
            firstResponse.getWriter().write("{\"error\":{\"code\":\"VALIDATION_FAILED\"}}");
            firstResponse.getWriter().flush();
            interceptor.afterCompletion(first, firstResponse, handlerMethod, null);

            MockHttpServletRequest retry = post("{\"body\":\"hello\"}", KEY);
            MockHttpServletResponse retryResponse = new MockHttpServletResponse();

            // Replaying a 422 for 24 hours would defeat the point of retrying: conditions may have changed.
            assertThat(interceptor.preHandle(retry, retryResponse, handlerMethod)).isTrue();
            assertThat(retryResponse.getContentAsString()).isEmpty();
        }
    }

    // ------------------------------------------------------------------ fail closed

    @Test
    @DisplayName("refuses the operation when the store cannot answer")
    void failsClosed() {
        IdempotencyInterceptor failing = new IdempotencyInterceptor(
                new UnavailableStore(), new ObjectMapper(), new SimpleMeterRegistry());
        MockHttpServletRequest request = post("{\"body\":\"hello\"}", KEY);

        // Fails closed on purpose: a network wobble is both what produced the retry and what took Redis
        // away, so proceeding unprotected is at its most dangerous exactly here.
        assertThatThrownBy(() -> failing.preHandle(request, new MockHttpServletResponse(), handlerMethod))
                .isInstanceOf(NexoraException.class)
                .extracting(e -> ((NexoraException) e).code())
                .isEqualTo(ErrorCode.IDEMPOTENCY_UNAVAILABLE);
    }

    // ------------------------------------------------------------------ helpers

    private MockHttpServletRequest post(String body, String key) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", ROUTE);
        if (key != null) {
            request.addHeader(RequestContext.HEADER_IDEMPOTENCY_KEY, key);
        }
        request.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, ROUTE);
        request.setContent(body.getBytes());
        // Stands in for what IdempotencyBuffering sets, so these tests exercise the interceptor rather
        // than the filter. The filter's own contract is that the attribute is present exactly when a body
        // was captured.
        request.setAttribute(IdempotencyBuffering.BODY_ATTRIBUTE, body);
        return request;
    }

    private static void signIn(UUID userId) {
        CurrentPrincipal.set(new NexoraPrincipal(
                userId,
                UUID.randomUUID(),
                Set.of(Role.USER),
                Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),
                null,
                null,
                "en", null));
    }

    /** A controller only so there is a real {@link HandlerMethod} to hand the interceptor. */
    static class DummyController {
        public void create() {
            // Never invoked; the interceptor only inspects the method's declaring type.
        }
    }

    /** A store that cannot answer, for the fail-closed case. */
    static final class UnavailableStore implements IdempotencyStore {
        @Override
        public Reservation reserve(IdempotencyScope scope, String fingerprint) {
            throw new StoreUnavailableException("redis is down", new RuntimeException());
        }

        @Override
        public void complete(IdempotencyScope scope, String responseBody) {
            // Unreachable in this test.
        }

        @Override
        public void abandon(IdempotencyScope scope) {
            // Unreachable in this test.
        }
    }
}
