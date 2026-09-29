package com.nexora.media.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;
import java.util.Locale;

/**
 * The optional GIF search provider ({@code nexora.gif.*}).
 *
 * <p>Off by default. {@code provider = none} — or a provider whose API key is blank — means the picker offers file
 * upload only and {@code GET /meta/config} reports {@code capabilities.gifSearch = false}; the search endpoints answer
 * {@code 501}. There is no fallback provider and no embedded key: an operator opts in by setting one of
 * {@code NEXORA_TENOR_API_KEY} or {@code NEXORA_GIPHY_API_KEY} and {@code NEXORA_GIF_PROVIDER}.
 *
 * <p>The key is only ever used server-side. Clients call {@code /api/v1/media/gifs/*}; the provider sees our server,
 * not the reader's session, and never the key in a browser.
 *
 * @param provider       {@code none}, {@code tenor} or {@code giphy}
 * @param tenorApiKey    Tenor (Google) API v2 key
 * @param tenorClientKey Tenor's {@code client_key} — an integration label the provider asks for; optional
 * @param giphyApiKey    Giphy API key
 * @param maxBytes       ceiling on one imported GIF, clamped to 1 KiB..25 MiB; the media image ceiling still applies
 * @param timeout        per-request timeout to the provider, clamped to 1..10 seconds
 */
@ConfigurationProperties(prefix = "nexora.gif")
public record GifProperties(String provider,
                            String tenorApiKey,
                            String tenorClientKey,
                            String giphyApiKey,
                            long maxBytes,
                            Duration timeout) {

    /** The providers this build can talk to. */
    public enum Provider { NONE, TENOR, GIPHY }

    private static final long DEFAULT_MAX_BYTES = 8L * 1024 * 1024;
    private static final long MAX_MAX_BYTES = 25L * 1024 * 1024;

    @org.springframework.boot.context.properties.bind.ConstructorBinding
    public GifProperties {
        provider = provider == null || provider.isBlank() ? "none" : provider.strip().toLowerCase(Locale.ROOT);
        tenorApiKey = blankToNull(tenorApiKey);
        tenorClientKey = blankToNull(tenorClientKey);
        giphyApiKey = blankToNull(giphyApiKey);
        maxBytes = maxBytes <= 0 ? DEFAULT_MAX_BYTES : Math.max(1024, Math.min(maxBytes, MAX_MAX_BYTES));
        timeout = timeout == null || timeout.isNegative() || timeout.isZero() ? Duration.ofSeconds(4)
                : (timeout.compareTo(Duration.ofSeconds(10)) > 0 ? Duration.ofSeconds(10)
                : (timeout.compareTo(Duration.ofSeconds(1)) < 0 ? Duration.ofSeconds(1) : timeout));
    }

    /** Everything off — the default, and what tests use. */
    public static GifProperties disabled() {
        return new GifProperties("none", null, null, null, 0, null);
    }

    /**
     * The provider actually in effect: the configured one only when its key is present. An unknown name is
     * {@link Provider#NONE}, so a typo in configuration disables the feature rather than failing startup or
     * guessing.
     */
    public Provider effectiveProvider() {
        return switch (provider) {
            case "tenor" -> tenorApiKey != null ? Provider.TENOR : Provider.NONE;
            case "giphy" -> giphyApiKey != null ? Provider.GIPHY : Provider.NONE;
            default -> Provider.NONE;
        };
    }

    public boolean configured() {
        return effectiveProvider() != Provider.NONE;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.strip();
    }

    /** Never prints a key. */
    @Override
    public String toString() {
        return "GifProperties[provider=%s, effective=%s, maxBytes=%d, timeout=%s]"
                .formatted(provider, effectiveProvider(), maxBytes, timeout);
    }
}
