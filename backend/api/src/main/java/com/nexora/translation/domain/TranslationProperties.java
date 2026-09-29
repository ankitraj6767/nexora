package com.nexora.translation.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.net.URI;
import java.time.Duration;
import java.util.Locale;

/**
 * The optional machine-translation provider ({@code nexora.translation.*}).
 *
 * <p>Off by default. {@code provider = none} — or a provider missing what it needs — means "See translation" is not
 * offered: {@code GET /meta/config} reports {@code capabilities.translation = false} and
 * {@code POST /translations} answers {@code 501}. There is no fallback provider and no embedded key.
 *
 * <ul>
 *   <li>{@code libretranslate} needs {@code baseUrl} (a self-hosted or hosted LibreTranslate); the key is optional,
 *       because a self-hosted instance often runs without one.</li>
 *   <li>{@code deepl} needs {@code apiKey}. {@code baseUrl} defaults to {@code https://api-free.deepl.com} for a
 *       free-plan key (DeepL's {@code :fx} suffix) and {@code https://api.deepl.com} otherwise.</li>
 *   <li>{@code google} (Cloud Translation v2) needs {@code apiKey}; {@code baseUrl} defaults to
 *       {@code https://translation.googleapis.com}.</li>
 * </ul>
 *
 * <p>The key is only ever sent server-side, in a request header rather than the URL, and never printed —
 * {@link #toString()} omits it.
 *
 * @param provider {@code none}, {@code libretranslate}, {@code deepl} or {@code google}
 * @param baseUrl  the provider's API origin, https only (the outbound guard refuses anything else)
 * @param apiKey   the provider's key
 * @param maxChars longest text sent in one request, clamped to 100..20 000; longer text is refused, not truncated
 * @param timeout  per-request timeout to the provider, clamped to 1..15 seconds
 */
@ConfigurationProperties(prefix = "nexora.translation")
public record TranslationProperties(String provider,
                                    String baseUrl,
                                    String apiKey,
                                    int maxChars,
                                    Duration timeout) {

    /** The providers this build can talk to. */
    public enum Provider { NONE, LIBRETRANSLATE, DEEPL, GOOGLE }

    private static final int DEFAULT_MAX_CHARS = 5_000;

    @org.springframework.boot.context.properties.bind.ConstructorBinding
    public TranslationProperties {
        provider = provider == null || provider.isBlank() ? "none" : provider.strip().toLowerCase(Locale.ROOT);
        baseUrl = stripTrailingSlash(blankToNull(baseUrl));
        apiKey = blankToNull(apiKey);
        maxChars = maxChars <= 0 ? DEFAULT_MAX_CHARS : Math.max(100, Math.min(maxChars, 20_000));
        timeout = timeout == null || timeout.isNegative() || timeout.isZero() ? Duration.ofSeconds(5)
                : (timeout.compareTo(Duration.ofSeconds(15)) > 0 ? Duration.ofSeconds(15)
                : (timeout.compareTo(Duration.ofSeconds(1)) < 0 ? Duration.ofSeconds(1) : timeout));
    }

    /** Everything off — the default, and what tests use. */
    public static TranslationProperties disabled() {
        return new TranslationProperties("none", null, null, 0, null);
    }

    /**
     * The provider actually in effect: the configured one only when it has what it needs. An unknown name is
     * {@link Provider#NONE}, so a typo disables the feature rather than failing startup or guessing.
     */
    public Provider effectiveProvider() {
        return switch (provider) {
            case "libretranslate" -> httpsOrigin(baseUrl) ? Provider.LIBRETRANSLATE : Provider.NONE;
            case "deepl" -> apiKey != null && (baseUrl == null || httpsOrigin(baseUrl)) ? Provider.DEEPL
                    : Provider.NONE;
            case "google" -> apiKey != null && (baseUrl == null || httpsOrigin(baseUrl)) ? Provider.GOOGLE
                    : Provider.NONE;
            default -> Provider.NONE;
        };
    }

    public boolean configured() {
        return effectiveProvider() != Provider.NONE;
    }

    /** The origin requests go to, with the provider's default filled in. Null when unconfigured. */
    public String effectiveBaseUrl() {
        return switch (effectiveProvider()) {
            case LIBRETRANSLATE -> baseUrl;
            case DEEPL -> baseUrl != null ? baseUrl
                    : (apiKey.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com");
            case GOOGLE -> baseUrl != null ? baseUrl : "https://translation.googleapis.com";
            case NONE -> null;
        };
    }

    /** The port the outbound guard must admit: the base URL's own, or 443. */
    public int effectivePort() {
        String origin = effectiveBaseUrl();
        if (origin == null) {
            return 443;
        }
        int port = URI.create(origin).getPort();
        return port == -1 ? 443 : port;
    }

    private static boolean httpsOrigin(String url) {
        if (url == null) {
            return false;
        }
        try {
            URI uri = new URI(url);
            return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
                    && uri.getRawUserInfo() == null && uri.getRawQuery() == null;
        } catch (java.net.URISyntaxException e) {
            return false;
        }
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.strip();
    }

    private static String stripTrailingSlash(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value;
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed.isEmpty() ? null : trimmed;
    }

    /** Never prints the key. */
    @Override
    public String toString() {
        return "TranslationProperties[provider=%s, effective=%s, baseUrl=%s, key=%s, maxChars=%d, timeout=%s]"
                .formatted(provider, effectiveProvider(), effectiveBaseUrl(), apiKey == null ? "unset" : "set",
                        maxChars, timeout);
    }
}
