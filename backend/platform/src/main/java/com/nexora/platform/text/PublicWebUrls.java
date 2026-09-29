package com.nexora.platform.text;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.Optional;

/**
 * The one rule for "a link a person may put on a public surface for other people to open".
 *
 * <p>Extracted from {@code pages.domain.PageContactRules} (a page's website and call-to-action) so that a profile's
 * links (V1074) are held to exactly the same standard. It lives in {@code platform} because {@code profiles} may not
 * import {@code pages} — {@code pages} already depends on {@code profiles}, so the reverse edge would be a cycle —
 * and a pure JDK function is what the shared kernel is for.
 *
 * <h2>What is accepted</h2>
 * An absolute {@code https} (or, where allowed, {@code http}) URL, at most {@link #MAX_LENGTH} characters, with no
 * whitespace, a host that contains a dot, and no credentials in the authority. Returned trimmed, otherwise unchanged:
 * this validates, it does not rewrite what the person typed.
 *
 * <h2>What is refused, and why</h2>
 * <ul>
 *   <li>Any other scheme ({@code javascript:}, {@code data:}, {@code file:}) and opaque URIs — a link that runs or
 *       reads something on the visitor's device is not a website.</li>
 *   <li>A dotless host, including {@code localhost}: it resolves on the visitor's own device or network, so it is
 *       never the owner's public site.</li>
 *   <li>User info ({@code https://yourbank.example@evil.example/}) — the classic credential-prefix disguise.</li>
 * </ul>
 */
public final class PublicWebUrls {

    /** Matches {@code pages_page.website_url}, {@code pages_page.cta_url} and {@code profiles_link.url}. */
    public static final int MAX_LENGTH = 500;

    private PublicWebUrls() {
    }

    /** The URL, trimmed, or empty when it is not an acceptable absolute {@code http} or {@code https} URL. */
    public static Optional<String> httpOrHttps(String raw) {
        return absolute(raw, false);
    }

    /** As {@link #httpOrHttps}, but {@code https} only — for a button the product itself renders as a call to act. */
    public static Optional<String> httpsOnly(String raw) {
        return absolute(raw, true);
    }

    private static Optional<String> absolute(String raw, boolean httpsOnly) {
        if (raw == null) {
            return Optional.empty();
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > MAX_LENGTH || trimmed.chars().anyMatch(Character::isWhitespace)) {
            return Optional.empty();
        }
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (URISyntaxException invalid) {
            return Optional.empty();
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        boolean allowed = httpsOnly ? scheme.equals("https") : scheme.equals("https") || scheme.equals("http");
        if (!allowed || uri.isOpaque()) {
            return Optional.empty();
        }
        String host = uri.getHost();
        if (host == null || host.isBlank() || !host.contains(".")) {
            return Optional.empty();
        }
        if (uri.getRawUserInfo() != null) {
            return Optional.empty();
        }
        return Optional.of(trimmed);
    }
}
