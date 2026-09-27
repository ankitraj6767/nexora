package com.nexora.platform.text;

import java.net.IDN;
import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/**
 * Host normalisation for link reputation.
 *
 * <p>One canonical form, used both when a staff member adds a domain to the reputation list and when a write is
 * checked against it. If the two sides normalised differently, a block on {@code Example.com} would miss
 * {@code https://WWW.example.com/} and the list would be decorative — so there is exactly one function, it lives
 * here, and both sides call it.
 *
 * <h2>The canonical form</h2>
 * <ol>
 *   <li>The host is taken from the URL's authority, after stripping userinfo ({@code https://paypal.com@evil.test/}
 *       is a link to {@code evil.test}, and that is the whole trick the userinfo form exists to play).</li>
 *   <li>Internationalised names are converted to their ASCII (punycode) form with {@link IDN#toASCII}. A homograph
 *       like {@code pаypal.com} with a Cyrillic "а" becomes {@code xn--pypal-4ve.com}, which is what it actually
 *       resolves to — and which does not match {@code paypal.com}, correctly.</li>
 *   <li>Lower-cased with {@link Locale#ROOT}, a trailing dot removed, and a single leading {@code www.} removed.</li>
 * </ol>
 *
 * <p>Matching is by the host <em>and every parent domain</em> down to two labels ({@link #candidates}), so an entry
 * for {@code evil.test} catches {@code a.b.evil.test}. It stops at two labels deliberately: an entry for a bare
 * public suffix like {@code co.uk} is still possible if a staff member types one, but the lookup never
 * <em>generates</em> {@code uk} as a candidate, so one mistaken single-label entry cannot block a whole TLD.
 */
public final class LinkHosts {

    /** RFC 1035's ceiling on a full name. Anything longer is not a host and is refused. */
    public static final int MAX_HOST_LENGTH = 253;

    private LinkHosts() {
    }

    /**
     * The canonical host of a URL, or empty when there is none worth checking.
     *
     * <p>Accepts a URL with or without a scheme, because the staff surface takes bare domains and the scanner
     * produces full URLs.
     */
    public static Optional<String> hostOf(String urlOrHost) {
        if (urlOrHost == null) {
            return Optional.empty();
        }
        String raw = urlOrHost.strip();
        if (raw.isEmpty() || raw.length() > 2048) {
            return Optional.empty();
        }
        String withScheme = raw.contains("://") ? raw : "http://" + raw;
        String authority;
        try {
            // getRawAuthority rather than getHost: getHost returns null for an internationalised name, which is
            // exactly the case the normalisation exists for.
            authority = URI.create(withScheme.replace(" ", "%20")).getRawAuthority();
        } catch (IllegalArgumentException malformed) {
            authority = authorityByHand(withScheme);
        }
        if (authority == null || authority.isEmpty()) {
            return Optional.empty();
        }
        return normaliseHost(authority);
    }

    /**
     * Canonicalises a bare host (or an authority with userinfo and port).
     */
    public static Optional<String> normaliseHost(String authority) {
        String host = authority;
        int at = host.lastIndexOf('@');
        if (at >= 0) {
            host = host.substring(at + 1);
        }
        if (host.startsWith("[")) {
            // An IPv6 literal. Kept whole and lower-cased; there is no parent domain to walk.
            int close = host.indexOf(']');
            return close > 0 ? Optional.of(host.substring(0, close + 1).toLowerCase(Locale.ROOT)) : Optional.empty();
        }
        int colon = host.indexOf(':');
        if (colon >= 0) {
            host = host.substring(0, colon);
        }
        host = percentDecode(host);
        while (host.endsWith(".")) {
            host = host.substring(0, host.length() - 1);
        }
        if (host.isEmpty()) {
            return Optional.empty();
        }
        String ascii;
        try {
            ascii = IDN.toASCII(host, IDN.ALLOW_UNASSIGNED);
        } catch (IllegalArgumentException invalid) {
            // Not a valid IDN. Refused rather than matched as-is, because a label the resolver would also refuse
            // is not a destination anybody can reach.
            return Optional.empty();
        }
        ascii = ascii.toLowerCase(Locale.ROOT);
        if (ascii.startsWith("www.") && ascii.indexOf('.', 4) > 0) {
            ascii = ascii.substring(4);
        }
        if (ascii.isEmpty() || ascii.length() > MAX_HOST_LENGTH) {
            return Optional.empty();
        }
        return Optional.of(ascii);
    }

    /**
     * The host and each parent domain with at least two labels, most specific first.
     *
     * <p>{@code a.b.example.com} → {@code [a.b.example.com, b.example.com, example.com]}.
     */
    public static List<String> candidates(String canonicalHost) {
        List<String> out = new ArrayList<>();
        if (canonicalHost == null || canonicalHost.isEmpty()) {
            return out;
        }
        out.add(canonicalHost);
        if (canonicalHost.startsWith("[") || isIpv4(canonicalHost)) {
            return out;
        }
        String current = canonicalHost;
        int dot;
        while ((dot = current.indexOf('.')) > 0) {
            String parent = current.substring(dot + 1);
            if (parent.indexOf('.') < 0) {
                break;
            }
            out.add(parent);
            current = parent;
        }
        return out;
    }

    /** Distinct canonical hosts of every link the scanner finds in {@code text}. */
    public static Set<String> hostsIn(String text) {
        Set<String> hosts = new LinkedHashSet<>();
        if (text == null || text.isBlank()) {
            return hosts;
        }
        for (ContentEntity entity : LinearScanner.scan(text, ContentEntity.Kind.LINK)) {
            hostOf(entity.value()).ifPresent(hosts::add);
        }
        return hosts;
    }

    private static boolean isIpv4(String host) {
        return host.chars().allMatch(c -> c == '.' || (c >= '0' && c <= '9'));
    }

    private static String authorityByHand(String url) {
        int start = url.indexOf("://") + 3;
        int end = start;
        while (end < url.length() && "/?#".indexOf(url.charAt(end)) < 0) {
            end++;
        }
        return url.substring(start, end);
    }

    /**
     * Decodes {@code %XX} escapes in a host.
     *
     * <p>{@code https://ev%69l.test} is a link to {@code evil.test} in every browser, so matching the escaped form
     * would be a trivial bypass. Malformed escapes are left as they are, which then fails IDN conversion.
     */
    private static String percentDecode(String host) {
        if (host.indexOf('%') < 0) {
            return host;
        }
        try {
            return java.net.URLDecoder.decode(host.replace("+", "%2B"), java.nio.charset.StandardCharsets.UTF_8);
        } catch (IllegalArgumentException malformed) {
            return host;
        }
    }
}
