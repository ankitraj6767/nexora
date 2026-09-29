package com.nexora.pages.domain;

import com.nexora.platform.text.PublicWebUrls;

import java.util.Optional;
import java.util.regex.Pattern;

/**
 * Validation for a page's contact details and call-to-action link (brief §23).
 *
 * <p>These values are rendered to every visitor as buttons and links, so each rule exists to stop a page from
 * turning its own profile into something that harms the person tapping it:
 *
 * <ul>
 *   <li><b>The CTA link must be {@code https}</b> with a real host and no embedded credentials. A button labelled
 *       "Book now" that opens {@code javascript:}, {@code data:}, a {@code file:} path or a plaintext
 *       {@code http} page is the exact shape of a phishing lure, and it would carry the page's name and verified
 *       badge with it.</li>
 *   <li><b>The website may be {@code http} or {@code https}</b> — it is shown as a link, not a call to act, and
 *       plenty of legitimate small-business sites still serve plain http. Every other scheme is refused.</li>
 *   <li><b>Email and phone are shape-checked</b>, not verified. The point is that a Call or Email button produces
 *       a {@code tel:} or {@code mailto:} target a device can actually open.</li>
 * </ul>
 *
 * <p>Pure functions, so the rules are tested without a database or a page. The URL rule itself is
 * {@link PublicWebUrls}, shared with profile links (V1074) so the two surfaces cannot drift apart.
 */
public final class PageContactRules {

    /** Matches {@code pages_page.cta_url} and {@code website_url}. */
    public static final int URL_MAX = PublicWebUrls.MAX_LENGTH;
    /** Matches {@code pages_page.contact_email}. */
    public static final int EMAIL_MAX = 320;
    /** Matches {@code pages_page.contact_phone}. */
    public static final int PHONE_MAX = 20;
    /** Matches {@code pages_page.contact_address} (V1064). */
    public static final int ADDRESS_MAX = 300;

    /** Deliberately loose: one {@code @}, something either side, a dot in the domain, no whitespace. */
    private static final Pattern EMAIL = Pattern.compile("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$");
    /** An optional leading {@code +}, then digits with spaces, dashes, dots or brackets; 6–15 digits in total. */
    private static final Pattern PHONE_CHARS = Pattern.compile("^\\+?[0-9 ().-]+$");

    private PageContactRules() {
    }

    /**
     * The CTA link, normalised, or empty when it is not an absolute {@code https} URL with a host and no
     * credentials, or is longer than {@link #URL_MAX}.
     */
    public static Optional<String> ctaUrl(String raw) {
        return PublicWebUrls.httpsOnly(raw);
    }

    /** The website, normalised, or empty when it is not an absolute {@code http(s)} URL. */
    public static Optional<String> websiteUrl(String raw) {
        return PublicWebUrls.httpOrHttps(raw);
    }

    public static boolean isValidEmail(String raw) {
        return raw != null && raw.length() <= EMAIL_MAX && EMAIL.matcher(raw).matches();
    }

    public static boolean isValidPhone(String raw) {
        if (raw == null || raw.length() > PHONE_MAX || !PHONE_CHARS.matcher(raw).matches()) {
            return false;
        }
        long digits = raw.chars().filter(Character::isDigit).count();
        return digits >= 6 && digits <= 15;
    }
}
