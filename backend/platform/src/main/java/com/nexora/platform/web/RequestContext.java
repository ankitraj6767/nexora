package com.nexora.platform.web;

import org.slf4j.MDC;

import java.util.Optional;
import java.util.UUID;

/**
 * Per-request context: correlation id and client identity.
 *
 * <p>Backed by {@link MDC} rather than a bare {@code ThreadLocal} so that every log line in the
 * request picks these up automatically without a single call site having to pass them. That is what
 * makes {@code requestId} usable as the join key across edge logs, application logs, traces and audit
 * events ({@code docs/operations/OBSERVABILITY.md} §1).
 *
 * <p>Values are advisory telemetry, <b>never</b> authorization input. {@code X-Nexora-Platform} and
 * {@code X-Nexora-App-Version} are trivially forgeable and are used only for version-floor
 * enforcement and segmentation. The authenticated principal is the only identity that matters, and it
 * lives in the security context, not here.
 */
public final class RequestContext {

    public static final String MDC_REQUEST_ID = "requestId";
    public static final String MDC_ACTOR_ID = "actorId";
    public static final String MDC_SESSION_ID = "sessionId";
    public static final String MDC_MODULE = "module";
    public static final String MDC_PLATFORM = "platform";
    public static final String MDC_APP_VERSION = "appVersion";
    public static final String MDC_ROUTE = "route";

    public static final String HEADER_REQUEST_ID = "X-Request-Id";
    public static final String HEADER_PLATFORM = "X-Nexora-Platform";
    public static final String HEADER_APP_VERSION = "X-Nexora-App-Version";
    public static final String HEADER_DEVICE_ID = "X-Nexora-Device-Id";
    public static final String HEADER_IDEMPOTENCY_KEY = "Idempotency-Key";
    public static final String HEADER_JUSTIFICATION = "X-Nexora-Justification";
    public static final String HEADER_CSRF = "X-Nexora-Csrf";

    private static final ThreadLocal<String> DEVICE_ID = new ThreadLocal<>();

    private RequestContext() {
    }

    /**
     * The concrete route of the current request, e.g. {@code GET /api/v1/posts/018f…}.
     *
     * <p>Note that this is the <b>concrete</b> URI and therefore high cardinality — it contains ids. It is
     * safe in a log line and on a span attribute, and must never become a metric tag; the templated route
     * is already a low-cardinality tag on {@code http.server.requests}. See
     * {@code ObservabilityConfiguration}.
     */
    public static Optional<String> route() {
        return Optional.ofNullable(MDC.get(MDC_ROUTE));
    }

    /** The current correlation id, or {@code "-"} outside a request (e.g. in a worker job). */
    public static String requestId() {
        String id = MDC.get(MDC_REQUEST_ID);
        return id == null ? "-" : id;
    }

    public static void setRequestId(String requestId) {
        MDC.put(MDC_REQUEST_ID, requestId);
    }

    public static Optional<UUID> actorId() {
        String raw = MDC.get(MDC_ACTOR_ID);
        if (raw == null || raw.isBlank()) {
            return Optional.empty();
        }
        try {
            return Optional.of(UUID.fromString(raw));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }

    /**
     * The current session id.
     *
     * <p>Used to mark "this device" in a session or sign-in list. Telemetry only — the authoritative
     * session for an authorization decision comes from the verified token via
     * {@code CurrentPrincipal}.
     */
    public static Optional<UUID> sessionId() {
        String raw = MDC.get(MDC_SESSION_ID);
        if (raw == null || raw.isBlank()) {
            return Optional.empty();
        }
        try {
            return Optional.of(UUID.fromString(raw));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }

    public static void setActor(UUID actorId, UUID sessionId) {
        if (actorId != null) {
            MDC.put(MDC_ACTOR_ID, actorId.toString());
        }
        if (sessionId != null) {
            MDC.put(MDC_SESSION_ID, sessionId.toString());
        }
    }

    public static Optional<String> platform() {
        return Optional.ofNullable(MDC.get(MDC_PLATFORM));
    }

    public static Optional<String> appVersion() {
        return Optional.ofNullable(MDC.get(MDC_APP_VERSION));
    }

    public static Optional<String> deviceId() {
        return Optional.ofNullable(DEVICE_ID.get());
    }

    static void setClient(String platform, String appVersion, String deviceId) {
        if (platform != null) {
            MDC.put(MDC_PLATFORM, platform);
        }
        if (appVersion != null) {
            MDC.put(MDC_APP_VERSION, appVersion);
        }
        DEVICE_ID.set(deviceId);
    }

    public static void setRoute(String route) {
        MDC.put(MDC_ROUTE, route);
    }

    /** Marks the owning module for the current unit of work, for log filtering by module. */
    public static void setModule(String module) {
        MDC.put(MDC_MODULE, module);
    }

    /**
     * Clears everything. Must be called in a {@code finally} block by whatever set the values —
     * a leaked MDC entry on a pooled or virtual thread attributes one user's log line to another.
     */
    public static void clear() {
        MDC.remove(MDC_REQUEST_ID);
        MDC.remove(MDC_ACTOR_ID);
        MDC.remove(MDC_SESSION_ID);
        MDC.remove(MDC_MODULE);
        MDC.remove(MDC_PLATFORM);
        MDC.remove(MDC_APP_VERSION);
        MDC.remove(MDC_ROUTE);
        DEVICE_ID.remove();
    }
}
