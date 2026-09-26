package com.nexora.platform.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Trust between the API and the server-side web tiers (the {@code apps/web}, {@code apps/admin} and
 * {@code apps/creator-studio} BFFs).
 *
 * <h2>Why this exists</h2>
 * The web clients never call the API from the browser: every request is made by the Next.js server, which
 * holds the session in httpOnly cookies ({@code adr/0012}). So the TCP peer the API sees for a web user is
 * the web server, and without this every web user on the platform shared <b>one</b> address — one
 * {@code signup.ip} bucket of 3 per hour, one {@code login.ip} bucket of 20 per ten minutes, and one
 * {@code /24}. Launch traffic from the web would have exhausted registration within minutes, and a single
 * attacker could have locked every web user out of signing in.
 *
 * <p>The BFF therefore asserts the end user's address and user agent, and proves it is the BFF with this
 * shared secret. The API believes the assertion only when the secret matches, so a client talking to the
 * API directly cannot choose its own rate-limit bucket.
 *
 * @param bffSharedSecret the value the BFF sends in {@code X-Nexora-Edge-Secret}. Empty disables the
 *                        mechanism entirely — asserted addresses are then ignored, which is the safe
 *                        direction. Required in production by {@code StartupSafetyValidator}'s sibling check
 *                        in {@link com.nexora.platform.web.TrustedClientAddressFilter}
 */
@ConfigurationProperties(prefix = "nexora.edge")
public record EdgeTrustProperties(SecretString bffSharedSecret) {

    public EdgeTrustProperties {
        if (bffSharedSecret == null) {
            bffSharedSecret = SecretString.empty();
        }
    }

    /** Whether a BFF can assert a client address at all. */
    public boolean enabled() {
        return !bffSharedSecret.isEmpty();
    }
}
