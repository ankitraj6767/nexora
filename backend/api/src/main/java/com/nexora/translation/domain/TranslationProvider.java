package com.nexora.translation.domain;

import java.io.IOException;
import java.util.Map;
import java.util.Optional;

/**
 * One machine-translation provider's API. Implementations never log the text, the key or a URL carrying either.
 */
interface TranslationProvider {

    /** POSTs a JSON body. A seam for tests; production is {@code SafeHttpClient.postJson}. */
    @FunctionalInterface
    interface Poster {
        /** @return the response body, or empty for a non-2xx answer */
        Optional<String> post(String url, Map<String, String> headers, String jsonBody)
                throws IOException, InterruptedException;
    }

    /** {@code libretranslate}, {@code deepl} or {@code google}: what the client labels the translation with. */
    String name();

    /**
     * Translates plain text.
     *
     * @param text           the text, already bounded by {@code nexora.translation.max-chars}
     * @param targetLanguage an ISO-639-1 code from {@code ContentLanguages.SUPPORTED}
     * @throws IOException when the provider cannot be reached, answers non-2xx, or answers something unreadable
     */
    Result translate(String text, String targetLanguage) throws IOException, InterruptedException;

    /**
     * @param text           the translation
     * @param sourceLanguage the language the provider detected, as it reported it; may be null
     */
    record Result(String text, String sourceLanguage) {
        /** Never prints the text. */
        @Override
        public String toString() {
            return "Result[chars=%d, source=%s]".formatted(text == null ? 0 : text.length(), sourceLanguage);
        }
    }
}
