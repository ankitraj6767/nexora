package com.nexora.media.domain;

import java.io.IOException;
import java.util.Optional;
import java.util.Set;

/**
 * One GIF provider's search API, as {@link GifService} needs it.
 *
 * <p>Implementations build the provider URL themselves from validated inputs; nothing a client sends becomes part of
 * a URL except a URL-encoded query, a charset-checked cursor and a charset-checked id. Safe search is fixed at the
 * provider's strictest level by each implementation and is not a parameter.
 */
interface GifCatalogue {

    /** Fetches a provider URL as text. A seam so tests supply canned JSON; production uses {@code SafeHttpClient}. */
    @FunctionalInterface
    interface Fetcher {
        Optional<String> get(String url) throws IOException, InterruptedException;
    }

    GifService.Page search(String query, String cursor, int limit) throws IOException, InterruptedException;

    GifService.Page trending(String cursor, int limit) throws IOException, InterruptedException;

    /** The download URL for one GIF, looked up by id — never taken from the client. */
    Optional<Download> resolve(String providerId) throws IOException, InterruptedException;

    /**
     * The exact hosts this provider serves GIF files from. Exact names, not suffixes: a suffix rule is one
     * mis-registered subdomain away from being an open fetch.
     */
    Set<String> mediaHosts();

    /** What the picker must credit, e.g. "tenor" / "giphy". */
    String name();

    /** A GIF file to fetch, with the provider's stated size when it gives one (0 when it does not). */
    record Download(String providerId, String url, long declaredBytes) {
    }

    /** Whether {@code url} is an https URL on one of {@code hosts}, with no userinfo and the default port. */
    static boolean onHosts(String url, Set<String> hosts) {
        if (url == null || url.isBlank()) {
            return false;
        }
        try {
            java.net.URI uri = new java.net.URI(url);
            String host = uri.getHost();
            return "https".equalsIgnoreCase(uri.getScheme())
                    && uri.getRawUserInfo() == null
                    && (uri.getPort() == -1 || uri.getPort() == 443)
                    && host != null
                    && hosts.contains(host.toLowerCase(java.util.Locale.ROOT));
        } catch (java.net.URISyntaxException e) {
            return false;
        }
    }
}
