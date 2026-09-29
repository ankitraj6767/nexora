package com.nexora.media.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.media.api.MediaView;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.http.SafeHttpClient;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * GIF search through an optional provider, and importing a chosen GIF as a real media asset.
 *
 * <h2>Why a proxy</h2>
 * The provider key stays on the server, the provider's safe-search is forced to its strictest level here rather than
 * trusted to a client, and the deployment's quota is spent under a per-account limit ({@code gif.search}). The
 * picker still loads <em>preview</em> thumbnails from the provider's CDN — only URLs on that provider's exact media
 * hosts are passed through — but what gets posted is never a provider URL.
 *
 * <h2>Import is a server-side fetch, so it is an SSRF surface, and is shaped accordingly</h2>
 * <ul>
 *   <li>The client sends a provider <b>id</b>, never a URL. The download URL comes from the provider's own API.</li>
 *   <li>That URL, and every redirect hop, must be https on one of the provider's exact media hosts
 *       ({@link GifCatalogue#mediaHosts()}) — enforced by {@code SafeHttpClient.getBytes}, which also runs the
 *       ordinary scheme/port/userinfo/private-address controls on each hop.</li>
 *   <li>The declared type must be {@code image/gif}, the body is capped at {@code nexora.gif.max-bytes}, and the
 *       bytes must start with a GIF signature.</li>
 *   <li>The bytes then enter the ordinary pipeline ({@link MediaService#importFetched}) as {@code UPLOADED}: scanned,
 *       bomb-checked and re-encoded like any upload, and owned by the importer.</li>
 * </ul>
 *
 * <h2>Honest when off</h2>
 * With no provider configured, {@link #available()} is false, {@code /meta/config} says so, and every method here
 * answers {@code 501} rather than an empty result that would look like "no GIFs match".
 */
@Service
@EnableConfigurationProperties(GifProperties.class)
public class GifService {

    private static final Logger log = LoggerFactory.getLogger(GifService.class);

    /** Provider ids are short alphanumeric tokens on both providers. Anything else never reaches a URL. */
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,64}");
    /** Tenor's {@code next} is base64-ish; Giphy's is our decimal offset. */
    private static final Pattern CURSOR = Pattern.compile("[A-Za-z0-9_\\-=.:+/]{1,256}");
    private static final int QUERY_MAX = 100;
    static final int PAGE_DEFAULT = 24;
    static final int PAGE_MAX = 50;
    private static final Set<String> GIF_TYPES = Set.of("image/gif");

    /** Downloads a binary body under the host allow-list. A seam for tests; production is {@code SafeHttpClient}. */
    @FunctionalInterface
    interface Downloader {
        Optional<SafeHttpClient.FetchedBytes> get(String url, long maxBytes, Predicate<String> hostAllowed,
                                                  Set<String> contentTypes) throws IOException, InterruptedException;
    }

    private final GifProperties properties;
    private final MediaService media;
    private final RateLimiter rateLimiter;
    private final GifCatalogue catalogue;
    private final Downloader downloader;

    @Autowired
    public GifService(GifProperties properties,
                      MediaService media,
                      RateLimiter rateLimiter,
                      ObjectMapper json,
                      ObjectProvider<MeterRegistry> meters) {
        this.properties = properties;
        this.media = media;
        this.rateLimiter = rateLimiter;
        SafeHttpClient http = new SafeHttpClient(meters.getIfAvailable(SimpleMeterRegistry::new),
                new SafeHttpClient.Settings(false, Set.of(443), properties.timeout()));
        this.catalogue = catalogueFor(properties, http::getText, json);
        this.downloader = http::getBytes;
        log.info("GIF search: {}", properties);
    }

    /** For tests: a catalogue and downloader that never touch the network. */
    GifService(GifProperties properties, MediaService media, RateLimiter rateLimiter,
               GifCatalogue catalogue, Downloader downloader) {
        this.properties = properties;
        this.media = media;
        this.rateLimiter = rateLimiter;
        this.catalogue = properties.configured() ? catalogue : null;
        this.downloader = downloader;
    }

    static GifCatalogue catalogueFor(GifProperties properties, GifCatalogue.Fetcher fetcher, ObjectMapper json) {
        return switch (properties.effectiveProvider()) {
            case TENOR -> new TenorGifCatalogue(properties.tenorApiKey(), properties.tenorClientKey(), fetcher, json);
            case GIPHY -> new GiphyGifCatalogue(properties.giphyApiKey(), fetcher, json);
            case NONE -> null;
        };
    }

    /** Whether GIF search and import work on this deployment. What {@code capabilities.gifSearch} reports. */
    public boolean available() {
        return catalogue != null;
    }

    /** {@code tenor} or {@code giphy} for the picker's required attribution; null when unavailable. */
    public String providerName() {
        return catalogue == null ? null : catalogue.name();
    }

    /** One page of search results. */
    public Page search(NexoraPrincipal actor, String query, String cursor, int limit) {
        GifCatalogue active = require();
        String q = query == null ? "" : query.strip();
        if (q.isEmpty()) {
            throw NexoraException.validation("q", "REQUIRED", "Type something to search for.");
        }
        if (q.codePointCount(0, q.length()) > QUERY_MAX) {
            throw NexoraException.validation("q", "TOO_LONG",
                    "Searches can be up to %d characters.".formatted(QUERY_MAX));
        }
        String validCursor = cursor(cursor);
        rateLimiter.consumeOrThrow(RateLimitPolicy.GIF_SEARCH, RateLimiter.userKey(actor.userId()));
        try {
            return active.search(q, validCursor, clamp(limit));
        } catch (IOException | RuntimeException e) {
            throw unavailable("search", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw unavailable("search", e);
        }
    }

    /** One page of the provider's trending GIFs. */
    public Page trending(NexoraPrincipal actor, String cursor, int limit) {
        GifCatalogue active = require();
        String validCursor = cursor(cursor);
        rateLimiter.consumeOrThrow(RateLimitPolicy.GIF_SEARCH, RateLimiter.userKey(actor.userId()));
        try {
            return active.trending(validCursor, clamp(limit));
        } catch (IOException | RuntimeException e) {
            throw unavailable("trending", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw unavailable("trending", e);
        }
    }

    /**
     * Fetches one provider GIF server-side and stores it as the caller's own media asset.
     *
     * @throws NexoraException {@code 501} when unavailable, {@code MEDIA_NOT_FOUND} for an id the provider does not
     *         know, {@code MEDIA_REJECTED} when the file fails a control, {@code DEPENDENCY_UNAVAILABLE} when the
     *         provider cannot be reached, {@code RATE_LIMITED} when the upload budget is spent
     */
    public MediaView importGif(NexoraPrincipal actor, String providerId) {
        GifCatalogue active = require();
        if (providerId == null || !validId(providerId)) {
            throw NexoraException.validation("providerId", "INVALID", "That GIF could not be found.");
        }
        // An import creates an asset, so it spends the same budget as an upload ticket.
        rateLimiter.consumeOrThrow(RateLimitPolicy.UPLOAD_TICKET, RateLimiter.userKey(actor.userId()));

        GifCatalogue.Download download;
        SafeHttpClient.FetchedBytes fetched;
        try {
            download = active.resolve(providerId)
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));
            if (!GifCatalogue.onHosts(download.url(), active.mediaHosts())) {
                log.warn("GIF import refused: provider {} returned a download URL off its media hosts", active.name());
                throw rejected();
            }
            if (download.declaredBytes() > properties.maxBytes()) {
                throw new NexoraException(ErrorCode.PAYLOAD_TOO_LARGE, "That GIF is too large to add.");
            }
            fetched = downloader.get(download.url(), properties.maxBytes(), allowedHosts(active), GIF_TYPES)
                    .orElseThrow(() -> unavailable("download", null));
        } catch (NexoraException e) {
            throw e;
        } catch (SafeHttpClient.BlockedRequestException e) {
            log.warn("GIF import refused by the outbound guard: {}", e.reason());
            throw "too-large".equals(e.reason())
                    ? new NexoraException(ErrorCode.PAYLOAD_TOO_LARGE, "That GIF is too large to add.")
                    : rejected();
        } catch (IOException | RuntimeException e) {
            throw unavailable("import", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw unavailable("import", e);
        }

        if (!isGif(fetched.bytes())) {
            // The declared type is the CDN's claim; the signature is what the bytes are.
            throw rejected();
        }
        return media.importFetched(actor, fetched.bytes(), "image/gif");
    }

    // ------------------------------------------------------------------ rules (package-visible for tests)

    /** The exact-host predicate handed to the downloader, applied to the first URL and every redirect. */
    static Predicate<String> allowedHosts(GifCatalogue catalogue) {
        Set<String> hosts = catalogue.mediaHosts();
        return host -> host != null && hosts.contains(host.toLowerCase(java.util.Locale.ROOT));
    }

    static boolean validId(String id) {
        return id != null && ID.matcher(id).matches();
    }

    static boolean isGif(byte[] bytes) {
        return bytes != null && bytes.length >= 6
                && bytes[0] == 'G' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == '8'
                && (bytes[4] == '7' || bytes[4] == '9') && bytes[5] == 'a';
    }

    private GifCatalogue require() {
        if (catalogue == null) {
            throw NexoraException.notImplemented("gif-search");
        }
        return catalogue;
    }

    private static String cursor(String cursor) {
        if (cursor == null || cursor.isBlank()) {
            return null;
        }
        if (!CURSOR.matcher(cursor).matches()) {
            throw new NexoraException(ErrorCode.INVALID_CURSOR);
        }
        return cursor;
    }

    private static int clamp(int limit) {
        return limit <= 0 ? PAGE_DEFAULT : Math.min(limit, PAGE_MAX);
    }

    private static NexoraException rejected() {
        return new NexoraException(ErrorCode.MEDIA_REJECTED, "That GIF couldn't be added. Try another one.");
    }

    private static NexoraException unavailable(String what, Throwable cause) {
        // The message never carries the provider URL: it contains the API key.
        log.warn("GIF {} failed: {}", what, cause == null ? "no response" : cause.getClass().getSimpleName());
        return new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE,
                "GIF search isn't responding right now. Please try again.");
    }

    // ------------------------------------------------------------------ views

    /**
     * One GIF in the picker. {@code previewUrl} is on the provider's own media CDN; nothing else is passed through.
     *
     * @param id    the provider's id — what {@code POST /media/gifs/import} takes
     * @param title the provider's description, for alt text; may be null
     */
    public record Gif(String id, String title, String previewUrl, int previewWidth, int previewHeight,
                      int width, int height) {
    }

    /** A page of GIFs. {@code nextCursor} is opaque and null on the last page. */
    public record Page(List<Gif> items, String nextCursor) {
    }
}
