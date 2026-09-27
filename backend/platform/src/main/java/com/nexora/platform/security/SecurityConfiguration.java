package com.nexora.platform.security;

import com.nexora.platform.config.NexoraProperties;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.argon2.Argon2PasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.util.List;

/**
 * The HTTP security baseline.
 *
 * <p>Spring Security is used here for the filter chain, the header baseline and password hashing —
 * <b>not</b> for authorization decisions. Those live in {@link AuthorizationInterceptor}, because our
 * model is RBAC <i>plus</i> ABAC and expressing per-object rules as authority strings or SpEL loses
 * half the model and makes the rule set unenumerable ({@code adr/0007}).
 *
 * <h2>Notable choices</h2>
 * <ul>
 *   <li><b>Stateless.</b> No server-side HTTP session. The bearer token is the only credential the API
 *       accepts, so there is no session to fixate and no cookie to forge.</li>
 *   <li><b>CSRF disabled — correctly.</b> CSRF protection defends cookie-authenticated requests. This
 *       API does not accept cookies at all, so there is nothing to protect. The web app's cookie lives
 *       in the Next.js BFF, which does implement double-submit CSRF ({@code adr/0012}). Disabling it
 *       here is a consequence of the architecture, not a shortcut.</li>
 *   <li><b>Everything permitted at the Spring layer.</b> Deliberate: the interceptor decides, and a
 *       second, partially-overlapping rule set in {@code authorizeHttpRequests} is how endpoints end up
 *       protected in one place and open in the other.</li>
 * </ul>
 */
@Configuration
@EnableWebSecurity
public class SecurityConfiguration {

    private final NexoraProperties properties;

    public SecurityConfiguration(NexoraProperties properties) {
        this.properties = properties;
    }

    @Bean
    public SecurityFilterChain apiSecurityFilterChain(HttpSecurity http,
                                                      JwtAuthenticationFilter jwtFilter)
            throws Exception {
        http
                .csrf(csrf -> csrf.disable())
                .cors(cors -> cors.configurationSource(corsConfigurationSource()))
                .sessionManagement(session ->
                        session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .httpBasic(basic -> basic.disable())
                .formLogin(form -> form.disable())
                .logout(logout -> logout.disable())
                .anonymous(Customizer.withDefaults())

                // Authorization is the interceptor's job. See the class comment.
                .authorizeHttpRequests(auth -> auth.anyRequest().permitAll())

                .addFilterBefore(jwtFilter, UsernamePasswordAuthenticationFilter.class)

                // Both handlers exist so that an unauthenticated or denied request that never reaches a
                // controller still returns the canonical envelope rather than Spring's HTML page.
                .exceptionHandling(handling -> handling
                        .authenticationEntryPoint((request, response, ex) ->
                                writeMinimalError(response, HttpServletResponse.SC_UNAUTHORIZED,
                                        "UNAUTHENTICATED", "Please sign in to continue."))
                        .accessDeniedHandler((request, response, ex) ->
                                writeMinimalError(response, HttpServletResponse.SC_FORBIDDEN,
                                        "FORBIDDEN", "You don't have permission to do that.")))

                .headers(headers -> headers
                        .contentTypeOptions(Customizer.withDefaults())
                        .frameOptions(frame -> frame.deny())
                        .httpStrictTransportSecurity(hsts -> hsts
                                .includeSubDomains(true)
                                .preload(true)
                                .maxAgeInSeconds(63_072_000))
                        .referrerPolicy(referrer -> referrer.policy(
                                org.springframework.security.web.header.writers
                                        .ReferrerPolicyHeaderWriter.ReferrerPolicy
                                        .STRICT_ORIGIN_WHEN_CROSS_ORIGIN))
                        .permissionsPolicyHeader(permissions -> permissions.policy(
                                "camera=(), microphone=(), geolocation=(), payment=()"))
                        .crossOriginOpenerPolicy(coop -> coop.policy(
                                org.springframework.security.web.header.writers
                                        .CrossOriginOpenerPolicyHeaderWriter.CrossOriginOpenerPolicy
                                        .SAME_ORIGIN))
                        // Every API response is user-specific. Caching one would be a data leak.
                        .cacheControl(Customizer.withDefaults()));

        return http.build();
    }

    /**
     * Argon2id, parameterised from configuration.
     *
     * <p>Defaults are the OWASP recommendation (m=19456 KiB, t=2, p=1) and are re-tuned annually
     * against a 100 ms target on production hardware. Each stored hash carries the parameters that
     * produced it, so raising them is a rehash-on-next-login rather than a migration.
     */
    @Bean
    public PasswordEncoder passwordEncoder() {
        NexoraProperties.Password config = properties.password();
        return new Argon2PasswordEncoder(
                config.saltLength(),
                config.hashLength(),
                config.parallelism(),
                config.memoryKib(),
                config.iterations());
    }

    /**
     * Fallback so that a deployable which has not wired the {@code auth} module still starts.
     * Overridden by the real Redis-backed implementation when present.
     */
    @Bean
    @ConditionalOnMissingBean(SessionRevocationCheck.class)
    public SessionRevocationCheck defaultSessionRevocationCheck() {
        return SessionRevocationCheck.ALWAYS_VALID;
    }

    /**
     * CORS.
     *
     * <p>An explicit origin allow-list, never a wildcard, and never reflecting the request's
     * {@code Origin}. In practice browsers reach the API through the Next.js BFF on the same origin, so
     * this matters mainly for local development and for the admin app on its own host.
     */
    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration configuration = new CorsConfiguration();
        configuration.setAllowedOrigins(List.of(
                properties.branding().webBaseUrl(),
                properties.branding().adminBaseUrl()));
        configuration.setAllowedMethods(List.of(
                HttpMethod.GET.name(), HttpMethod.POST.name(), HttpMethod.PUT.name(),
                HttpMethod.PATCH.name(), HttpMethod.DELETE.name(), HttpMethod.OPTIONS.name()));
        configuration.setAllowedHeaders(List.of(
                "Authorization", "Content-Type", "Accept", "Accept-Language",
                "X-Request-Id", "X-Nexora-Platform", "X-Nexora-App-Version",
                "X-Nexora-Device-Id", "X-Nexora-Csrf", "X-Nexora-Justification",
                "Idempotency-Key"));
        configuration.setExposedHeaders(List.of(
                "X-Request-Id", "Retry-After",
                "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset",
                // The opaque cursor for list endpoints whose body predates cursors and must stay a bare JSON
                // array for clients already in the field (GET /posts/{id}/comments). Exposed so a browser
                // client can read it at all — an unexposed header is invisible to fetch().
                "X-Next-Cursor"));
        // No credentials: the API is bearer-only, so allowing credentialed cross-origin requests would
        // only widen the surface without enabling anything we use.
        configuration.setAllowCredentials(false);
        configuration.setMaxAge(3600L);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/api/**", configuration);
        return source;
    }

    /**
     * Minimal hand-written envelope for failures that never reach {@code ProblemMapper}.
     *
     * <p>Kept deliberately tiny and free of any request detail so that a filter-level rejection cannot
     * become an information leak.
     */
    private static void writeMinimalError(HttpServletResponse response,
                                         int status,
                                         String code,
                                         String message) throws java.io.IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.setHeader("Cache-Control", "private, no-store");
        response.getWriter().write(
                "{\"error\":{\"code\":\"%s\",\"message\":\"%s\",\"requestId\":\"%s\"}}"
                        .formatted(code, message, com.nexora.platform.web.RequestContext.requestId()));
    }
}
