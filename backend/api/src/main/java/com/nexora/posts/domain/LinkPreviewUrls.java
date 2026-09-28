package com.nexora.posts.domain;

import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.Optional;

/**
 * The URL rules link previews run on: what counts as the same link, what is fetched, and what image URL is kept.
 *
 * <p>Deliberately narrower than {@code SafeHttpClient}'s own checks, not a replacement for them. These decide what
 * this feature wants; the client decides what is safe to connect to, and it runs on every hop regardless.
 */
final class LinkPreviewUrls {

    /** {@code posts_link_preview.normalized_url} and {@code image_url} are {@code varchar(2048)}. */
    static final int MAX_LENGTH = 2048;

    private LinkPreviewUrls() {
    }

    /**
     * The identity of a link: scheme and host lower-cased, default port and fragment dropped, path and query kept
     * byte-for-byte. Two posts linking {@code HTTPS://Example.com/a#top} and {@code https://example.com/a} share one
     * preview row and one fetch. The query is kept because it is frequently the page ({@code ?v=…}); tracking
     * parameters are not stripped, since telling which parameters are tracking is a guess.
     *
     * @return empty for anything that is not an absolute http(s) URL with a host and no credentials
     */
    static Optional<String> normalise(String raw) {
        if (raw == null) {
            return Optional.empty();
        }
        String trimmed = raw.strip();
        if (trimmed.isEmpty() || trimmed.length() > MAX_LENGTH) {
            return Optional.empty();
        }
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (URISyntaxException e) {
            return Optional.empty();
        }
        if (!uri.isAbsolute() || uri.isOpaque() || uri.getRawUserInfo() != null) {
            return Optional.empty();
        }
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            return Optional.empty();
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            return Optional.empty();
        }
        int port = uri.getPort();
        boolean defaultPort = port == -1 || ("https".equals(scheme) && port == 443)
                || ("http".equals(scheme) && port == 80);

        StringBuilder normal = new StringBuilder(trimmed.length());
        normal.append(scheme).append("://").append(host.toLowerCase(Locale.ROOT));
        if (!defaultPort) {
            normal.append(':').append(port);
        }
        String path = uri.getRawPath();
        normal.append(path == null || path.isEmpty() ? "/" : path);
        if (uri.getRawQuery() != null) {
            normal.append('?').append(uri.getRawQuery());
        }
        String result = normal.toString();
        return result.length() > MAX_LENGTH ? Optional.empty() : Optional.of(result);
    }

    /**
     * What is actually requested: the normalised link with {@code http} upgraded to {@code https}.
     *
     * <p>{@code SafeHttpClient} refuses plain HTTP by default and that default is not relaxed for previews — a
     * plain-HTTP response can be rewritten by anything on the path, and what it would rewrite is text shown under
     * somebody's post. Nearly every site that still links as {@code http://} serves the same page over TLS; the few
     * that do not simply get no preview.
     */
    static String fetchUrl(String normalized) {
        return normalized.startsWith("http://") ? "https://" + normalized.substring("http://".length())
                : normalized;
    }

    /** {@code posts_link_preview.url_hash}: SHA-256 of the normalised form, so the unique index is fixed-width. */
    static byte[] hash(String normalized) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(normalized.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is a required JDK algorithm", e);
        }
    }

    /**
     * An {@code og:image} value as something a client may load directly, or empty.
     *
     * <p>Resolved against the page, because relative image paths are common. {@code https} only — a client loading
     * {@code http} next to our content is mixed content, and the column's check constraint refuses it anyway —
     * with a host, no credentials, and within the column. {@code data:} and {@code javascript:} fail the scheme
     * test. The server never fetches it: whether the image exists is the client's problem, and fetching it would
     * make this server a proxy for whatever a page names.
     */
    static Optional<String> imageUrl(String raw, URI page) {
        if (raw == null || raw.isBlank() || raw.length() > MAX_LENGTH) {
            return Optional.empty();
        }
        URI resolved;
        try {
            URI candidate = new URI(raw.strip());
            resolved = page == null ? candidate : page.resolve(candidate);
        } catch (URISyntaxException | IllegalArgumentException e) {
            return Optional.empty();
        }
        if (!resolved.isAbsolute() || resolved.isOpaque()
                || !"https".equalsIgnoreCase(resolved.getScheme())
                || resolved.getRawUserInfo() != null
                || resolved.getHost() == null || resolved.getHost().isBlank()) {
            return Optional.empty();
        }
        String text = "https" + resolved.toString().substring(resolved.getScheme().length());
        return text.length() > MAX_LENGTH ? Optional.empty() : Optional.of(text);
    }
}
