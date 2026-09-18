package com.nexora.auth.web;

import com.nexora.auth.domain.ClientContext;
import com.nexora.platform.web.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;

import java.util.Locale;
import java.util.Set;

/**
 * Builds a {@link ClientContext} from an HTTP request.
 *
 * <h2>Why this is a separate class in {@code web}</h2>
 * {@code ClientContext} is a pure record that the whole {@code auth} domain takes as a parameter — login,
 * MFA, token rotation, verification, password reset and the WebAuthn ceremonies all receive one. It used to
 * carry its own {@code from(HttpServletRequest)} factory, which made the domain layer depend on the servlet
 * API and broke {@code LayerArchTest.domainIsTransportAgnostic}.
 *
 * <p>That rule is not style. A domain class that can read a request is a domain class that cannot be called
 * from the outbox drain, a scheduled worker, or a plain unit test — and all three call into this domain. The
 * record was already transport-agnostic in every respect except this one static method, so the method moved
 * and nothing else had to change: the two callers are both controllers, which is where a servlet request is
 * legitimately in scope.
 *
 * <p>The header-reading and truncation rules moved verbatim. Nothing about what is collected changed.
 */
public final class ClientContexts {

    private static final Set<String> KNOWN_PLATFORMS = Set.of("android", "ios", "web", "admin");
    private static final int USER_AGENT_MAX = 500;

    private ClientContexts() {
    }

    /**
     * Reads the self-reported client facts from request headers.
     *
     * <p>Every value here is forgeable and none of it is an authorization input. An unrecognised platform
     * becomes null rather than being stored verbatim, because the column has a check constraint and a forged
     * header must not be able to cause a 500.
     */
    public static ClientContext from(HttpServletRequest request) {
        return new ClientContext(
                normalisePlatform(request.getHeader(RequestContext.HEADER_PLATFORM)),
                truncate(request.getHeader(RequestContext.HEADER_APP_VERSION), 20),
                truncate(request.getHeader(RequestContext.HEADER_DEVICE_ID), 200),
                // The container's resolved remote address, not the X-Forwarded-For header. With
                // `server.forward-headers-strategy: framework` the proxy chain has already been applied, so
                // this is the client's address; reading the header here would trust a value a client can set.
                request.getRemoteAddr(),
                truncate(request.getHeader(HttpHeaders.USER_AGENT), USER_AGENT_MAX),
                // Resolved from a GeoIP database when one is configured. None is, so this stays null rather
                // than being guessed — a wrong city on a security screen is worse than no city.
                null);
    }

    private static String normalisePlatform(String raw) {
        if (raw == null) {
            return null;
        }
        String lower = raw.strip().toLowerCase(Locale.ROOT);
        return KNOWN_PLATFORMS.contains(lower) ? lower : null;
    }

    private static String truncate(String value, int max) {
        if (value == null) {
            return null;
        }
        String stripped = value.strip();
        if (stripped.isEmpty()) {
            return null;
        }
        return stripped.length() <= max ? stripped : stripped.substring(0, max);
    }
}
