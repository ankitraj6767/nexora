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
 * Giphy API v1 ({@code api.giphy.com}).
 *
 * <p>{@code rating=g} on every call — Giphy's strictest rating, fixed here rather than configurable. Giphy pages by
 * offset, which is carried as the opaque cursor; Giphy refuses offsets above 4999, so paging stops there.
 */
final class GiphyGifCatalogue implements GifCatalogue {

    private static final String BASE = "https://api.giphy.com/v1/gifs";
    private static final int MAX_OFFSET = 4999;

    /** Where Giphy serves files from. Exact hosts; see {@link GifCatalogue#mediaHosts()}. */
    static final Set<String> MEDIA_HOSTS = Set.of(
            "media.giphy.com", "i.giphy.com",
            "media0.giphy.com", "media1.giphy.com", "media2.giphy.com", "media3.giphy.com", "media4.giphy.com");

    private final String apiKey;
    private final Fetcher fetcher;
    private final ObjectMapper json;

    GiphyGifCatalogue(String apiKey, Fetcher fetcher, ObjectMapper json) {
        this.apiKey = apiKey;
        this.fetcher = fetcher;
        this.json = json;
    }

    @Override
    public String name() {
        return "giphy";
    }

    @Override
    public Set<String> mediaHosts() {
        return MEDIA_HOSTS;
    }

    @Override
    public GifService.Page search(String query, String cursor, int limit) throws IOException, InterruptedException {
        int offset = offset(cursor);
        return page(fetch("/search", "q=" + encode(query) + common(offset, limit)), offset);
    }

    @Override
    public GifService.Page trending(String cursor, int limit) throws IOException, InterruptedException {
        int offset = offset(cursor);
        return page(fetch("/trending", common(offset, limit).substring(1)), offset);
    }

    @Override
    public Optional<Download> resolve(String providerId) throws IOException, InterruptedException {
        JsonNode data = fetch("/" + encode(providerId), "api_key=" + encode(apiKey)).path("data");
        if (!providerId.equals(data.path("id").asText())) {
            return Optional.empty();
        }
        JsonNode original = data.path("images").path("original");
        String url = original.path("url").asText(null);
        return url == null ? Optional.empty()
                : Optional.of(new Download(providerId, url, original.path("size").asLong(0)));
    }

    private String common(int offset, int limit) {
        return "&limit=" + limit + "&offset=" + offset + "&rating=g&api_key=" + encode(apiKey);
    }

    private JsonNode fetch(String path, String query) throws IOException, InterruptedException {
        Optional<String> body = fetcher.get(BASE + path + "?" + query);
        if (body.isEmpty()) {
            throw new IOException("Giphy answered with a non-2xx status");
        }
        return json.readTree(body.get());
    }

    /** The cursor is a decimal offset; {@link GifService} has already checked its charset. */
    private static int offset(String cursor) {
        if (cursor == null) {
            return 0;
        }
        try {
            return Math.max(0, Math.min(Integer.parseInt(cursor), MAX_OFFSET));
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private GifService.Page page(JsonNode root, int offset) {
        List<GifService.Gif> items = new ArrayList<>();
        JsonNode data = root.path("data");
        for (JsonNode result : data) {
            String id = result.path("id").asText("");
            JsonNode images = result.path("images");
            JsonNode preview = images.path("fixed_width_small");
            if (preview.isMissingNode() || preview.path("url").isMissingNode()) {
                preview = images.path("fixed_width");
            }
            JsonNode full = images.path("original");
            String previewUrl = preview.path("url").asText(null);
            if (!GifService.validId(id) || !GifCatalogue.onHosts(previewUrl, MEDIA_HOSTS)) {
                continue;
            }
            String title = result.path("title").asText(null);
            items.add(new GifService.Gif(id, title == null || title.isBlank() ? null : title, previewUrl,
                    preview.path("width").asInt(0), preview.path("height").asInt(0),
                    full.path("width").asInt(0), full.path("height").asInt(0)));
        }
        int count = root.path("pagination").path("count").asInt(data.size());
        int total = root.path("pagination").path("total_count").asInt(0);
        int nextOffset = offset + count;
        boolean more = count > 0 && nextOffset < total && nextOffset <= MAX_OFFSET;
        return new GifService.Page(List.copyOf(items), more ? Integer.toString(nextOffset) : null);
    }

    private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }
}
