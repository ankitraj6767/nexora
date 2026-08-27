package com.nexora.platform.web;

import com.nexora.platform.id.Uuid7;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.regex.Pattern;

/**
 * First filter in the chain. Establishes the correlation id and client context, and emits one
 * structured access log line per request.
 *
 * <p>Ordered {@link Ordered#HIGHEST_PRECEDENCE} so that even an authentication failure or a rate-limit
 * rejection is logged with a {@code requestId} the user can quote to support.
 *
 * <h2>Why the incoming request id is validated rather than trusted</h2>
 * A client-supplied {@code X-Request-Id} is convenient (it lets a mobile client correlate its own
 * telemetry with ours) but it is attacker-controlled. An unbounded value can be used to inject
 * newlines into logs, blow up log storage, or poison a log-based alert. We accept it only when it
 * matches a conservative shape, and otherwise silently replace it.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class NexoraRequestContextFilter extends OncePerRequestFilter {

    private static final Logger accessLog = LoggerFactory.getLogger("nexora.access");

    /** Matches the edge's generated ids, ULIDs and UUIDs, and nothing exotic. */
    private static final Pattern SAFE_REQUEST_ID = Pattern.compile("^[A-Za-z0-9_-]{8,64}$");
    private static final Pattern SAFE_PLATFORM = Pattern.compile("^(android|ios|web|admin)$");
    private static final Pattern SAFE_APP_VERSION = Pattern.compile("^\\d{1,4}(\\.\\d{1,4}){0,3}$");
    private static final Pattern SAFE_DEVICE_ID = Pattern.compile("^[A-Za-z0-9_.:-]{8,128}$");

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {
        long startedAt = System.nanoTime();
        String requestId = resolveRequestId(request);

        try {
            RequestContext.setRequestId(requestId);
            RequestContext.setClient(
                    sanitise(request.getHeader(RequestContext.HEADER_PLATFORM), SAFE_PLATFORM),
                    sanitise(request.getHeader(RequestContext.HEADER_APP_VERSION), SAFE_APP_VERSION),
                    sanitise(request.getHeader(RequestContext.HEADER_DEVICE_ID), SAFE_DEVICE_ID));
            RequestContext.setRoute(request.getMethod() + " " + request.getRequestURI());

            // Echo the id so a client can log it and a user can quote it to support.
            response.setHeader(RequestContext.HEADER_REQUEST_ID, requestId);

            chain.doFilter(request, response);
        } finally {
            long durationMs = (System.nanoTime() - startedAt) / 1_000_000L;
            logAccess(request, response, durationMs);
            RequestContext.clear();
        }
    }

    /**
     * Health and metrics endpoints are excluded from the access log: they fire every few seconds from
     * the load balancer and Prometheus, and would otherwise dominate log volume and cost.
     */
    @Override
    protected boolean shouldNotFilterAsyncDispatch() {
        return false;
    }

    private void logAccess(HttpServletRequest request, HttpServletResponse response, long durationMs) {
        String uri = request.getRequestURI();
        if (uri.startsWith("/actuator")) {
            return;
        }

        int status = response.getStatus();
        if (status >= 500) {
            accessLog.error("{} {} -> {} in {}ms", request.getMethod(), uri, status, durationMs);
        } else if (status >= 400) {
            accessLog.warn("{} {} -> {} in {}ms", request.getMethod(), uri, status, durationMs);
        } else {
            accessLog.info("{} {} -> {} in {}ms", request.getMethod(), uri, status, durationMs);
        }
    }

    private static String resolveRequestId(HttpServletRequest request) {
        String supplied = request.getHeader(RequestContext.HEADER_REQUEST_ID);
        if (supplied != null && SAFE_REQUEST_ID.matcher(supplied).matches()) {
            return supplied;
        }
        // Uuid7 rather than a random UUID so ids sort by time, which makes a log search over a window
        // cheap even when the log store has no index on the field.
        return Uuid7.generate().toString();
    }

    private static String sanitise(String value, Pattern allowed) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String trimmed = value.trim();
        return allowed.matcher(trimmed).matches() ? trimmed : null;
    }
}
