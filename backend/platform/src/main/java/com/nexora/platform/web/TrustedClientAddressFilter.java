package com.nexora.platform.web;

import com.nexora.platform.config.EdgeTrustProperties;
import com.nexora.platform.config.NexoraProperties;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Enumeration;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Lets the web BFF tell the API who the end user actually is, and nobody else.
 *
 * <p>See {@link EdgeTrustProperties} for why: without it, every web user shares the web server's address,
 * so the per-IP registration and login limiters meter the whole web platform as one client.
 *
 * <h2>The rules</h2>
 * <ul>
 *   <li>The asserted values are honoured <b>only</b> when {@code X-Nexora-Edge-Secret} matches the configured
 *       secret, compared in constant time. Otherwise they are ignored — not rejected, because a stray header
 *       from a misconfigured proxy should degrade to "rate limited as the proxy", not to an outage.</li>
 *   <li>The address must be an IP literal. A value that is not is ignored; it is never passed to a resolver,
 *       because {@code InetAddress.getByName} on a hostname performs DNS, and an attacker-chosen lookup on
 *       every request is its own problem.</li>
 *   <li>The secret header is removed from the request the application sees, so no downstream code — and no
 *       request logging — can read it.</li>
 * </ul>
 *
 * <p>Ordered after {@code ForwardedHeaderFilter} ({@code HIGHEST_PRECEDENCE + 1}) so an authenticated BFF
 * assertion wins over {@code X-Forwarded-For}, and before Spring Security and the idempotency buffer so every
 * rate limiter reads the asserted address.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 2)
public class TrustedClientAddressFilter extends OncePerRequestFilter {

    public static final String HEADER_SECRET = "X-Nexora-Edge-Secret";
    public static final String HEADER_CLIENT_IP = "X-Nexora-Client-Ip";
    public static final String HEADER_CLIENT_USER_AGENT = "X-Nexora-Client-User-Agent";

    private static final Logger log = LoggerFactory.getLogger(TrustedClientAddressFilter.class);

    private static final Pattern IPV4 = Pattern.compile(
            "^((25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$");
    /** Hex, colons and an optional embedded IPv4 tail. Must contain a colon, so it can never be a hostname. */
    private static final Pattern IPV6 = Pattern.compile("^[0-9A-Fa-f:.]{2,45}$");
    private static final int USER_AGENT_MAX = 500;

    private final byte[] secret;
    private final Counter accepted;
    private final Counter refused;

    @org.springframework.beans.factory.annotation.Autowired
    public TrustedClientAddressFilter(EdgeTrustProperties edge, NexoraProperties properties,
                                      MeterRegistry meters) {
        this(edge, properties.env(), meters);
    }

    TrustedClientAddressFilter(EdgeTrustProperties edge, NexoraProperties.Env env, MeterRegistry meters) {
        this.secret = edge.enabled()
                ? edge.bffSharedSecret().reveal().getBytes(StandardCharsets.UTF_8)
                : new byte[0];
        this.accepted = Counter.builder("nexora_edge_client_assertion_total")
                .tag("outcome", "accepted").register(meters);
        this.refused = Counter.builder("nexora_edge_client_assertion_total")
                .tag("outcome", "refused").register(meters);

        if (edge.enabled() && env.isProductionLike()
                && (edge.bffSharedSecret().isPlaceholder() || edge.bffSharedSecret().length() < 32)) {
            // A published or short secret lets anybody choose their own rate-limit bucket, which is worse
            // than the mechanism being off. Same stance as StartupSafetyValidator on every other secret.
            throw new IllegalStateException("nexora.edge.bff-shared-secret is a placeholder or shorter than "
                    + "32 characters; refusing to start in " + env);
        }
        if (!edge.enabled() && env.isProductionLike()) {
            // Loud rather than fatal: the realtime and worker processes share this configuration and have no
            // BFF in front of them. For the api it is a launch defect, and this line says exactly which one.
            log.warn("nexora.edge.bff-shared-secret is unset: every web user will be rate limited as the web "
                    + "server's single address. Set NEXORA_EDGE_BFF_SHARED_SECRET on the api and the web tiers.");
        }
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {
        String presented = request.getHeader(HEADER_SECRET);
        if (presented == null) {
            chain.doFilter(request, response);
            return;
        }

        if (secret.length == 0 || !MessageDigest.isEqual(
                secret, presented.getBytes(StandardCharsets.UTF_8))) {
            refused.increment();
            chain.doFilter(new AssertedClientRequest(request, null, null), response);
            return;
        }

        String address = ipLiteral(request.getHeader(HEADER_CLIENT_IP));
        String userAgent = truncate(request.getHeader(HEADER_CLIENT_USER_AGENT));
        if (address != null) {
            accepted.increment();
        }
        chain.doFilter(new AssertedClientRequest(request, address, userAgent), response);
    }

    /** The normalised literal, or {@code null} when the value is not an IP address. */
    static String ipLiteral(String raw) {
        if (raw == null) {
            return null;
        }
        String value = raw.strip();
        boolean v4 = IPV4.matcher(value).matches();
        boolean v6 = !v4 && value.indexOf(':') >= 0 && IPV6.matcher(value).matches();
        if (!v4 && !v6) {
            return null;
        }
        try {
            // Safe: the patterns above admit only literals, for which getByName performs no lookup.
            return InetAddress.getByName(value).getHostAddress();
        } catch (UnknownHostException e) {
            return null;
        }
    }

    private static String truncate(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String stripped = value.strip();
        return stripped.length() <= USER_AGENT_MAX ? stripped : stripped.substring(0, USER_AGENT_MAX);
    }

    /** Presents the asserted address and user agent, and hides the secret and assertion headers. */
    static final class AssertedClientRequest extends HttpServletRequestWrapper {

        private final String address;
        private final String userAgent;

        AssertedClientRequest(HttpServletRequest request, String address, String userAgent) {
            super(request);
            this.address = address;
            this.userAgent = userAgent;
        }

        @Override
        public String getRemoteAddr() {
            return address != null ? address : super.getRemoteAddr();
        }

        @Override
        public String getRemoteHost() {
            return address != null ? address : super.getRemoteHost();
        }

        @Override
        public String getHeader(String name) {
            if (hidden(name)) {
                return null;
            }
            if (userAgent != null && HttpHeaders.USER_AGENT.equalsIgnoreCase(name)) {
                return userAgent;
            }
            return super.getHeader(name);
        }

        @Override
        public Enumeration<String> getHeaders(String name) {
            if (hidden(name)) {
                return Collections.emptyEnumeration();
            }
            if (userAgent != null && HttpHeaders.USER_AGENT.equalsIgnoreCase(name)) {
                return Collections.enumeration(java.util.List.of(userAgent));
            }
            return super.getHeaders(name);
        }

        @Override
        public Enumeration<String> getHeaderNames() {
            return Collections.enumeration(Collections.list(super.getHeaderNames()).stream()
                    .filter(name -> !hidden(name))
                    .toList());
        }

        private static boolean hidden(String name) {
            if (name == null) {
                return false;
            }
            String lower = name.toLowerCase(Locale.ROOT);
            return lower.equals(HEADER_SECRET.toLowerCase(Locale.ROOT))
                    || lower.equals(HEADER_CLIENT_IP.toLowerCase(Locale.ROOT))
                    || lower.equals(HEADER_CLIENT_USER_AGENT.toLowerCase(Locale.ROOT));
        }
    }
}
