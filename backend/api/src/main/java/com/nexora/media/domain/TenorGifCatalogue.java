package com.nexora.media.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * Tenor API v2 ({@code tenor.googleapis.com}).
 *
 * <p>{@code contentfilter=high} on every call — Tenor's strictest rating, fixed here rather than configurable. The
 * picker gets {@code tinygif} previews; an import downloads {@code gif}.
 */
final class TenorGifCatalogue implements GifCatalogue {

    private static final String BASE = "https://tenor.googleapis.com/v2/";

    /** Where Tenor serves files from. Exact hosts; see {@link GifCatalogue#mediaHosts()}. */
    static final Set<String> MEDIA_HOSTS = Set.of("media.tenor.com", "media1.tenor.com", "c.tenor.com");

    private final String apiKey;
    private final String clientKey;
    private final Fetcher fetcher;
    private final ObjectMapper json;

    TenorGifCatalogue(String apiKey, String clientKey, Fetcher fetcher, ObjectMapper json) {
        this.apiKey = apiKey;
        this.clientKey = clientKey;
        this.fetcher = fetcher;
        this.json = json;
    }

    @Override
    public String name() {
        return "tenor";
    }

    @Override
    public Set<String> mediaHosts() {
        return MEDIA_HOSTS;
    }

    @Override
    public GifService.Page search(String query, String cursor, int limit) throws IOException, InterruptedException {
        return page(fetch("search", "q=" + encode(query) + common(cursor, limit)));
    }

    @Override
    public GifService.Page trending(String cursor, int limit) throws IOException, InterruptedException {
        return page(fetch("featured", common(cursor, limit).substring(1)));
    }

    @Override
    public Optional<Download> resolve(String providerId) throws IOException, InterruptedException {
        JsonNode root = fetch("posts", "ids=" + encode(providerId) + "&media_filter=gif" + keys());
        for (JsonNode result : root.path("results")) {
            if (providerId.equals(result.path("id").asText())) {
                JsonNode gif = result.path("media_formats").path("gif");
                String url = gif.path("url").asText(null);
                if (url != null) {
                    return Optional.of(new Download(providerId, url, gif.path("size").asLong(0)));
                }
            }
        }
        return Optional.empty();
    }

    private String common(String cursor, int limit) {
        return "&limit=" + limit
                + "&contentfilter=high"
                + "&media_filter=gif,tinygif"
                + (cursor == null ? "" : "&pos=" + encode(cursor))
                + keys();
    }

    private String keys() {
        return "&key=" + encode(apiKey) + (clientKey == null ? "" : "&client_key=" + encode(clientKey));
    }

    private JsonNode fetch(String endpoint, String query) throws IOException, InterruptedException {
        Optional<String> body = fetcher.get(BASE + endpoint + "?" + query);
        if (body.isEmpty()) {
            throw new IOException("Tenor answered with a non-2xx status");
        }
        return json.readTree(body.get());
    }

    private GifService.Page page(JsonNode root) {
        List<GifService.Gif> items = new ArrayList<>();
        for (JsonNode result : root.path("results")) {
            String id = result.path("id").asText("");
            JsonNode formats = result.path("media_formats");
            JsonNode preview = formats.path("tinygif");
            JsonNode full = formats.path("gif");
            String previewUrl = preview.path("url").asText(null);
            if (!GifService.validId(id) || !GifCatalogue.onHosts(previewUrl, MEDIA_HOSTS)) {
                // An item whose preview is not on Tenor's own CDN is dropped rather than passed to a client that
                // would then load an arbitrary URL.
                continue;
            }
            items.add(new GifService.Gif(id, blankToNull(result.path("content_description").asText(null)),
                    previewUrl, dim(preview, 0), dim(preview, 1), dim(full, 0), dim(full, 1)));
        }
        String next = blankToNull(root.path("next").asText(null));
        return new GifService.Page(List.copyOf(items), items.isEmpty() || "0".equals(next) ? null : next);
    }

    private static int dim(JsonNode format, int index) {
        return format.path("dims").path(index).asInt(0);
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }

    private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }
}
