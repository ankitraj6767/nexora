package com.nexora.translation.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.util.Map;
import java.util.Optional;

/**
 * LibreTranslate ({@code POST /translate}), hosted or self-hosted.
 *
 * <p>{@code source=auto} so the provider detects the language; {@code format=text} so nothing in a post is
 * interpreted as markup. The key, when there is one, travels in the JSON body — LibreTranslate's only option, and
 * still never in a URL.
 */
final class LibreTranslateProvider implements TranslationProvider {

    private final String baseUrl;
    private final String apiKey;
    private final Poster poster;
    private final ObjectMapper json;

    LibreTranslateProvider(String baseUrl, String apiKey, Poster poster, ObjectMapper json) {
        this.baseUrl = baseUrl;
        this.apiKey = apiKey;
        this.poster = poster;
        this.json = json;
    }

    @Override
    public String name() {
        return "libretranslate";
    }

    @Override
    public Result translate(String text, String targetLanguage) throws IOException, InterruptedException {
        ObjectNode body = json.createObjectNode()
                .put("q", text)
                .put("source", "auto")
                .put("target", targetLanguage)
                .put("format", "text");
        if (apiKey != null) {
            body.put("api_key", apiKey);
        }
        Optional<String> response = poster.post(baseUrl + "/translate", Map.of(), json.writeValueAsString(body));
        if (response.isEmpty()) {
            throw new IOException("LibreTranslate answered with a non-2xx status");
        }
        JsonNode root = json.readTree(response.get());
        String translated = root.path("translatedText").asText(null);
        if (translated == null) {
            throw new IOException("LibreTranslate answered without translatedText");
        }
        return new Result(translated, root.path("detectedLanguage").path("language").asText(null));
    }
}
