package com.nexora.translation.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

/**
 * DeepL API v2 ({@code POST /v2/translate}).
 *
 * <p>The key goes in the {@code Authorization: DeepL-Auth-Key} header, which is the only form DeepL still accepts.
 * DeepL wants a regional variant for a few targets ({@code EN-US}, {@code PT-BR}, {@code ZH-HANS}); every other
 * supported code is sent upper-cased. A language DeepL does not offer answers {@code 4xx}, which surfaces as
 * {@code DEPENDENCY_UNAVAILABLE} like any other provider refusal.
 */
final class DeepLTranslationProvider implements TranslationProvider {

    private final String baseUrl;
    private final String apiKey;
    private final Poster poster;
    private final ObjectMapper json;

    DeepLTranslationProvider(String baseUrl, String apiKey, Poster poster, ObjectMapper json) {
        this.baseUrl = baseUrl;
        this.apiKey = apiKey;
        this.poster = poster;
        this.json = json;
    }

    @Override
    public String name() {
        return "deepl";
    }

    @Override
    public Result translate(String text, String targetLanguage) throws IOException, InterruptedException {
        ObjectNode body = json.createObjectNode();
        body.putArray("text").add(text);
        body.put("target_lang", targetCode(targetLanguage));
        Optional<String> response = poster.post(baseUrl + "/v2/translate",
                Map.of("Authorization", "DeepL-Auth-Key " + apiKey), json.writeValueAsString(body));
        if (response.isEmpty()) {
            throw new IOException("DeepL answered with a non-2xx status");
        }
        JsonNode first = json.readTree(response.get()).path("translations").path(0);
        String translated = first.path("text").asText(null);
        if (translated == null) {
            throw new IOException("DeepL answered without a translation");
        }
        return new Result(translated, first.path("detected_source_language").asText(null));
    }

    static String targetCode(String language) {
        return switch (language) {
            case "en" -> "EN-US";
            case "pt" -> "PT-BR";
            case "zh" -> "ZH-HANS";
            default -> language.toUpperCase(Locale.ROOT);
        };
    }
}
