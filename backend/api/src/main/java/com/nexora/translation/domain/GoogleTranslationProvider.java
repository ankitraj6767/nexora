package com.nexora.translation.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.util.Map;
import java.util.Optional;

/**
 * Google Cloud Translation v2 ({@code POST /language/translate/v2}).
 *
 * <p>The key goes in the {@code X-goog-api-key} header rather than the {@code key=} query parameter, so no URL this
 * class builds ever carries it. {@code format=text} so a post is not parsed as HTML and entities come back as
 * characters.
 */
final class GoogleTranslationProvider implements TranslationProvider {

    private final String baseUrl;
    private final String apiKey;
    private final Poster poster;
    private final ObjectMapper json;

    GoogleTranslationProvider(String baseUrl, String apiKey, Poster poster, ObjectMapper json) {
        this.baseUrl = baseUrl;
        this.apiKey = apiKey;
        this.poster = poster;
        this.json = json;
    }

    @Override
    public String name() {
        return "google";
    }

    @Override
    public Result translate(String text, String targetLanguage) throws IOException, InterruptedException {
        ObjectNode body = json.createObjectNode()
                .put("q", text)
                .put("target", targetLanguage)
                .put("format", "text");
        Optional<String> response = poster.post(baseUrl + "/language/translate/v2",
                Map.of("X-goog-api-key", apiKey), json.writeValueAsString(body));
        if (response.isEmpty()) {
            throw new IOException("Google Translation answered with a non-2xx status");
        }
        JsonNode first = json.readTree(response.get()).path("data").path("translations").path(0);
        String translated = first.path("translatedText").asText(null);
        if (translated == null) {
            throw new IOException("Google Translation answered without a translation");
        }
        return new Result(translated, first.path("detectedSourceLanguage").asText(null));
    }
}
