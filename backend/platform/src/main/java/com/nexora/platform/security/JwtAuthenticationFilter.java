package com.nexora.platform.security;

import com.nexora.platform.web.RequestContext;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.Optional;

/**
 * Establishes the authenticated principal from a bearer token.
 *
 * <h2>Bearer only</h2>
 * This filter reads {@code Authorization: Bearer …} and <b>nothing else</b>. It never reads a cookie.
 * That is what makes CSRF against the API structurally impossible rather than merely defended: a
 * browser cannot be tricked into authenticating a cross-site request, because a browser-attached
 * credential is not accepted at all. The web app terminates its cookie session in the Next.js BFF and
 * calls the API with a bearer token ({@code adr/0012}).
 *
 * <h2>Never rejects here</h2>
 * A missing or invalid token leaves the principal anonymous and lets the request continue. Whether
 * anonymous is acceptable is decided by {@link AuthorizationInterceptor} from the handler's
 * declaration — which means a public route works, and a protected route produces a {@code 401} through
 * the single error path in {@code ProblemMapper} rather than from a filter writing its own body.
 */
@Component
public class JwtAuthenticationFilter extends OncePerRequestFilter {

    private static final Logger log = LoggerFactory.getLogger(JwtAuthenticationFilter.class);
    private static final String BEARER_PREFIX = "Bearer ";

    private final JwtService jwtService;
    private final PrincipalLoader principalLoader;
    private final SessionRevocationCheck revocationCheck;

    public JwtAuthenticationFilter(JwtService jwtService,
                                   PrincipalLoader principalLoader,
                                   SessionRevocationCheck revocationCheck) {
        this.jwtService = jwtService;
        this.principalLoader = principalLoader;
        this.revocationCheck = revocationCheck;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {
        try {
            extractBearerToken(request)
                    .flatMap(jwtService::verify)
                    .filter(this::sessionStillValid)
                    .flatMap(claims -> principalLoader.load(claims.userId(), claims.sessionId())
                            .map(principal -> withAuthMethods(principal, claims)))
                    .ifPresent(principal -> {
                        CurrentPrincipal.set(principal);
                        RequestContext.setActor(principal.userId(), principal.sessionId());
                    });

            chain.doFilter(request, response);
        } finally {
            // Pooled and virtual threads are reused. A leaked security context would attribute the
            // next request to the previous caller, which is the worst possible bug in this file.
            CurrentPrincipal.clear();
        }
    }

    /**
     * Skips endpoints that are never authenticated, so a health check does not pay for a token parse
     * and a Redis round trip several times a second.
     */
    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI();
        return path.startsWith("/actuator")
                || path.equals("/api/v1/meta/status")
                || path.equals("/api/v1/meta/minimum-versions");
    }

    private boolean sessionStillValid(JwtService.TokenClaims claims) {
        if (revocationCheck.isRevoked(claims.sessionId())) {
            log.debug("Rejected a token whose session has been revoked");
            return false;
        }
        return true;
    }

    /**
     * The AMR list is the one thing we take from the token rather than the database, because it
     * describes <i>this session's</i> authentication event. Everything else — roles, permissions,
     * state, trust level — comes from {@link PrincipalLoader}.
     */
    private NexoraPrincipal withAuthMethods(NexoraPrincipal principal, JwtService.TokenClaims claims) {
        return new NexoraPrincipal(
                principal.userId(),
                principal.sessionId(),
                principal.roles(),
                principal.permissions(),
                principal.accountState(),
                principal.trustLevel(),
                principal.ageBand(),
                claims.authMethods(),
                principal.lastStepUpAt(),
                principal.breakGlassSessionId(),
                principal.locale(),
                // From the loader, never from a token claim. A client-supplied country would let a reader edit
                // their way out of a geo restriction, which is the same reasoning that keeps roles and trust
                // level off the token.
                principal.countryCode());
    }

    private static Optional<String> extractBearerToken(HttpServletRequest request) {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (header == null || !header.startsWith(BEARER_PREFIX)) {
            return Optional.empty();
        }
        String token = header.substring(BEARER_PREFIX.length()).trim();
        return token.isEmpty() ? Optional.empty() : Optional.of(token);
    }
}
