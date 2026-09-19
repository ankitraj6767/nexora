package com.nexora.platform.security.audit;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerMapping;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The enforcement behind {@code @RequiresPermission(audited = true)}.
 *
 * <h2>What these tests protect, in order of how bad the failure is</h2>
 *
 * <p><b>An audited route succeeding with no row.</b> The state this interceptor was written to end: forty routes
 * carried the flag, nine wrote a row, and nothing checked. {@link Fallback#writesARowWhenTheHandlerWroteNone()} is
 * the assertion that the flag now does something.
 *
 * <p><b>A row asserting an action that did not happen.</b> Worse than a missing row, because it is evidence. Both
 * {@link Skips} cases cover it — a refused request and a thrown handler must not be recorded as accesses.
 *
 * <p><b>A leaked ThreadLocal.</b> The quietest and most dangerous: a stale {@code satisfied} makes the <em>next</em>
 * request on a pooled thread appear to have written a row it did not, which is a silent hole in the trail that
 * grows with traffic. {@link Hygiene} covers the normal and exceptional paths.
 */
@DisplayName("audit enforcement")
class AuditEnforcementInterceptorTest {

    private static final UUID ACTOR = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");

    private final List<AuditTrailPort.AccessRecord> written = new ArrayList<>();
    private final MeterRegistry meters = new SimpleMeterRegistry();

    /** Records rather than mocks, because every assertion here is about the row's content. */
    private final AuditTrailPort trail = written::add;

    private final AuditEnforcementInterceptor interceptor =
            new AuditEnforcementInterceptor(provider(trail), provider(meters));

    @AfterEach
    void clearAmbientState() {
        AuditExpectation.clear();
        CurrentPrincipal.clear();
    }

    // ------------------------------------------------------------------ fixtures

    /** A stand-in controller, so the annotations under test are real ones read off a real method. */
    @SuppressWarnings("unused")
    static final class Controller {

        @RequiresPermission(value = Permission.ADMIN_USER_CONTACT_READ_CASE, audited = true)
        void auditedRoute() {
        }

        @RequiresPermission(Permission.ADMIN_USER_READ)
        void unauditedRoute() {
        }
    }

    private static HandlerMethod handler(String methodName) {
        try {
            Method method = Controller.class.getDeclaredMethod(methodName);
            return new HandlerMethod(new Controller(), method);
        } catch (NoSuchMethodException e) {
            throw new IllegalStateException(e);
        }
    }

    private static MockHttpServletRequest request(String method, String route) {
        MockHttpServletRequest request = new MockHttpServletRequest(method, route);
        request.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, route);
        return request;
    }

    private static void signedIn() {
        CurrentPrincipal.set(new NexoraPrincipal(
                ACTOR, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T2,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", null));
    }

    private double counter(String outcome) {
        var found = meters.find("nexora_audit_enforcement_total").tag("outcome", outcome).counter();
        return found == null ? 0 : found.count();
    }

    private static <T> ObjectProvider<T> provider(T value) {
        @SuppressWarnings("unchecked")
        ObjectProvider<T> provider = Mockito.mock(ObjectProvider.class);
        Mockito.when(provider.getIfAvailable()).thenReturn(value);
        return provider;
    }

    // ------------------------------------------------------------------ tests

    @Nested
    @DisplayName("the fallback row")
    class Fallback {

        @Test
        @DisplayName("is written when an audited handler wrote nothing")
        void writesARowWhenTheHandlerWroteNone() {
            signedIn();
            MockHttpServletRequest request = request("GET", "/api/v1/admin/users/{userId}/contact");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("auditedRoute");

            interceptor.preHandle(request, response, handler);
            interceptor.afterCompletion(request, response, handler, null);

            assertThat(written).hasSize(1);
            assertThat(written.get(0).actor().userId()).isEqualTo(ACTOR);
            assertThat(written.get(0).route()).isEqualTo("/api/v1/admin/users/{userId}/contact");
            assertThat(written.get(0).httpMethod()).isEqualTo("GET");
            assertThat(counter("written-by-fallback")).isEqualTo(1);
        }

        @Test
        @DisplayName("derives its action from the permission, not the route")
        void namesTheActionAfterThePermission() {
            // A route template changes when a URL is restructured; a permission string is what the action is,
            // and it is already the vocabulary RBAC_MATRIX.md and the authz metrics use. The `.accessed` suffix
            // is what distinguishes a backstop row from a purpose-built one when reading the trail.
            signedIn();
            MockHttpServletRequest request = request("GET", "/api/v1/admin/users/{userId}/contact");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("auditedRoute");

            interceptor.preHandle(request, response, handler);
            interceptor.afterCompletion(request, response, handler, null);

            assertThat(written.get(0).action())
                    .isEqualTo(Permission.ADMIN_USER_CONTACT_READ_CASE.replace(':', '.') + ".accessed");
        }

        @Test
        @DisplayName("carries the justification header so a case-bound read keeps its stated reason")
        void carriesTheJustification() {
            signedIn();
            MockHttpServletRequest request = request("GET", "/api/v1/admin/users/{userId}/contact");
            request.addHeader("X-Nexora-Justification", "case 1234, verifying a reported impersonation");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("auditedRoute");

            interceptor.preHandle(request, response, handler);
            interceptor.afterCompletion(request, response, handler, null);

            assertThat(written.get(0).justification())
                    .isEqualTo("case 1234, verifying a reported impersonation");
        }

        @Test
        @DisplayName("is not written when the handler wrote its own row")
        void standsAsideForAPurposeBuiltWrite() {
            // The nine routes that already audit properly must not acquire a second, weaker row describing the
            // same action — the trail would then double-count every moderation decision.
            signedIn();
            MockHttpServletRequest request = request("POST", "/api/v1/moderation/cases/{caseId}/decision");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("auditedRoute");

            interceptor.preHandle(request, response, handler);
            AuditExpectation.satisfy();
            interceptor.afterCompletion(request, response, handler, null);

            assertThat(written).isEmpty();
            assertThat(counter("written-by-handler")).isEqualTo(1);
        }
    }

    @Nested
    @DisplayName("skips")
    class Skips {

        @Test
        @DisplayName("an unaudited route entirely, allocating nothing")
        void ignoresUnauditedRoutes() {
            signedIn();
            MockHttpServletRequest request = request("GET", "/api/v1/admin/users/{userId}");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("unauditedRoute");

            interceptor.preHandle(request, response, handler);

            assertThat(AuditExpectation.isExpected())
                    .as("a ThreadLocal entry on every request to every endpoint is pure cost")
                    .isFalse();

            interceptor.afterCompletion(request, response, handler, null);
            assertThat(written).isEmpty();
        }

        @Test
        @DisplayName("a refused request, so a 403 scan cannot fill the audit table")
        void doesNotRecordARefusedRequest() {
            // security_audit_event is append-only and nobody may delete from it, including SUPER_ADMIN. A row
            // per refusal would make an unauthenticated scan of an admin path a way to grow it without bound.
            signedIn();
            MockHttpServletRequest request = request("GET", "/api/v1/admin/users/{userId}/contact");
            MockHttpServletResponse response = new MockHttpServletResponse();
            response.setStatus(403);
            HandlerMethod handler = handler("auditedRoute");

            interceptor.preHandle(request, response, handler);
            interceptor.afterCompletion(request, response, handler, null);

            assertThat(written).isEmpty();
            assertThat(counter("skipped-unsuccessful")).isEqualTo(1);
        }

        @Test
        @DisplayName("a handler that threw, because the action may have rolled back")
        void doesNotRecordAFailedHandler() {
            // An audit row asserting an action took place when its transaction rolled back is worse than no
            // row, because it is evidence.
            signedIn();
            MockHttpServletRequest request = request("POST", "/api/v1/admin/users/{userId}/state");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("auditedRoute");

            interceptor.preHandle(request, response, handler);
            interceptor.afterCompletion(request, response, handler, new IllegalStateException("boom"));

            assertThat(written).isEmpty();
            assertThat(counter("skipped-unsuccessful")).isEqualTo(1);
        }

        @Test
        @DisplayName("a 5xx, for the same reason")
        void doesNotRecordAServerError() {
            signedIn();
            MockHttpServletRequest request = request("POST", "/api/v1/admin/users/{userId}/state");
            MockHttpServletResponse response = new MockHttpServletResponse();
            response.setStatus(500);
            HandlerMethod handler = handler("auditedRoute");

            interceptor.preHandle(request, response, handler);
            interceptor.afterCompletion(request, response, handler, null);

            assertThat(written).isEmpty();
        }
    }

    @Nested
    @DisplayName("ThreadLocal hygiene")
    class Hygiene {

        @Test
        @DisplayName("clears the expectation after a normal request")
        void clearsOnTheHappyPath() {
            signedIn();
            MockHttpServletRequest request = request("GET", "/api/v1/admin/users/{userId}/contact");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("auditedRoute");

            interceptor.preHandle(request, response, handler);
            interceptor.afterCompletion(request, response, handler, null);

            assertThat(AuditExpectation.isExpected()).isFalse();
            assertThat(AuditExpectation.isSatisfied()).isFalse();
        }

        @Test
        @DisplayName("clears the expectation even when the audit write itself throws")
        void clearsWhenTheTrailThrows() {
            // The case the `finally` exists for. Without it, a trail that throws leaves `satisfied` set on a
            // pooled thread, and the next audited request on that thread is recorded as already audited — a
            // hole in the trail that widens under load and never appears in a log.
            AuditTrailPort throwing = record -> {
                throw new IllegalStateException("database down");
            };
            AuditEnforcementInterceptor fragile =
                    new AuditEnforcementInterceptor(provider(throwing), provider(meters));

            signedIn();
            MockHttpServletRequest request = request("GET", "/api/v1/admin/users/{userId}/contact");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("auditedRoute");

            fragile.preHandle(request, response, handler);
            try {
                fragile.afterCompletion(request, response, handler, null);
            } catch (RuntimeException expected) {
                // The port's contract says implementations must not throw. This one does, to prove the
                // ThreadLocal is cleared regardless of whether that contract is honoured.
            }

            assertThat(AuditExpectation.isExpected()).isFalse();
        }

        @Test
        @DisplayName("satisfy() on a request that expects nothing is harmless")
        void satisfyWithoutAnExpectationIsANoOp() {
            // Most audit writes happen on routes without the flag — a moderation decision audits itself
            // regardless. AuditWriter calls satisfy() unconditionally, so this must not throw or leave state.
            AuditExpectation.satisfy();

            assertThat(AuditExpectation.isExpected()).isFalse();
            assertThat(AuditExpectation.isSatisfied()).isFalse();
        }
    }

    @Nested
    @DisplayName("no audit implementation present")
    class NoImplementation {

        @Test
        @DisplayName("is counted and logged rather than ignored")
        void reportsAMissingTrail() {
            // A deployment running audited routes with no AuditTrailPort bean is a real misconfiguration.
            // Silently doing nothing here would make it indistinguishable from a healthy deployment.
            AuditEnforcementInterceptor unwired =
                    new AuditEnforcementInterceptor(provider(null), provider(meters));

            signedIn();
            MockHttpServletRequest request = request("GET", "/api/v1/admin/users/{userId}/contact");
            MockHttpServletResponse response = new MockHttpServletResponse();
            HandlerMethod handler = handler("auditedRoute");

            unwired.preHandle(request, response, handler);
            unwired.afterCompletion(request, response, handler, null);

            assertThat(counter("no-implementation")).isEqualTo(1);
        }
    }
}
