package com.nexora.platform.web;

import com.nexora.platform.security.NexoraPrincipal;
import jakarta.servlet.http.HttpServletRequest;

/**
 * A module's hook for reacting to something a request header says about the caller.
 *
 * <h2>Why this exists rather than each module registering its own interceptor</h2>
 * A module can add a {@code WebMvcConfigurer} and register an interceptor, and Spring will honour it — but the
 * <b>order</b> relative to {@link com.nexora.platform.security.AuthorizationInterceptor} then depends on the
 * relative precedence of two unrelated configuration classes. Get it wrong and the interceptor runs before the
 * principal is resolved, sees the anonymous principal, and does nothing. It does not fail; it silently stops
 * working for authenticated callers, which is every caller it was written for.
 *
 * <p>That is the failure shape this repository keeps recording: a mechanism that exists, is registered, is
 * documented, and is inert. So ordering is not left to configuration precedence. {@code WebMvcConfiguration}
 * registers {@link PostAuthorizationSignalInterceptor} immediately after authorization, and implementations of
 * this interface are invoked from there — after the principal is known, before the handler runs.
 *
 * <h2>Contract</h2>
 * <ul>
 *   <li>Called only for an <b>authenticated</b> caller. An implementation never sees the anonymous principal,
 *       so it does not need to check.</li>
 *   <li>Called on every matching request, so an implementation that writes must be cheap and idempotent. The
 *       cheap path is reading a header and returning; anything more should be gated on that.</li>
 *   <li><b>Must not throw.</b> A signal is advisory, and failing a request because a side effect of a header
 *       could not be recorded would make an optional feature a source of outages. The interceptor absorbs and
 *       logs, and an implementation that relies on that is relying on documented behaviour.</li>
 *   <li>Must not write to the response. The handler has not run.</li>
 * </ul>
 *
 * <p>Deliberately narrow: one method, no ordering between implementations, no way to abort the request. A hook
 * that could refuse a request would be a second authorization mechanism in a place nobody looks for one.
 */
public interface AuthenticatedRequestSignal {

    /**
     * Reacts to the request, or does nothing.
     *
     * @param request the incoming request, for its headers. Read-only in practice
     * @param principal the resolved caller, never anonymous
     */
    void observe(HttpServletRequest request, NexoraPrincipal principal);
}
