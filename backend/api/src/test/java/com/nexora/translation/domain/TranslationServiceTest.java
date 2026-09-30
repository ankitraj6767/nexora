package com.nexora.translation.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.comments.api.CommentText;
import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.cache.InMemoryCache;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostText;
import com.nexora.translation.domain.TranslationService.TargetType;
import com.nexora.translation.domain.TranslationService.Translation;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.io.IOException;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Machine translation: configuration gating, the read gate, the cache key, and provider failure mapping. No network —
 * the provider is a stub, and the provider adapters are fed canned JSON through the {@code Poster} seam.
 */
@DisplayName("translation: See translation")
class TranslationServiceTest {

    private static final UUID USER = Uuid7.generate();
    private static final UUID POST = Uuid7.generate();
    private static final UUID COMMENT = Uuid7.generate();
    private static final ObjectMapper JSON = new ObjectMapper();

    private final PostText posts = Mockito.mock(PostText.class);
    private final CommentText comments = Mockito.mock(CommentText.class);
    private final ContentLanguagePreferences preferences = Mockito.mock(ContentLanguagePreferences.class);
    private final RateLimiter limiter = Mockito.mock(RateLimiter.class);
    private final CachePort cache = new InMemoryCache(JSON, Clock.systemUTC());

    private static NexoraPrincipal principal(String locale) {
        return new NexoraPrincipal(USER, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                locale, "IN");
    }

    private static TranslationProperties deepl() {
        return new TranslationProperties("deepl", null, "secret-key:fx", 0, null);
    }

    /** A provider that counts its calls and echoes the text back, tagged with the target. */
    private static class StubProvider implements TranslationProvider {
        final AtomicInteger calls = new AtomicInteger();
        IOException failure;

        @Override
        public String name() {
            return "deepl";
        }

        @Override
        public Result translate(String text, String targetLanguage) throws IOException {
            calls.incrementAndGet();
            if (failure != null) {
                throw failure;
            }
            return new Result("[" + targetLanguage + "] " + text, "HI");
        }
    }

    private TranslationService service(TranslationProperties properties, TranslationProvider provider,
                                       CachePort cachePort) {
        when(preferences.of(USER)).thenReturn(ContentLanguagePreferences.Preferences.NONE);
        return new TranslationService(properties, provider, posts, comments, preferences, limiter, cachePort,
                new SimpleMeterRegistry());
    }

    private void postReadable(String body, String audience) {
        when(posts.readableBy(any(), eq(POST)))
                .thenReturn(Optional.of(new PostText.ReadableText(POST, body, "hi", audience)));
    }

    @Nested
    @DisplayName("configuration gating")
    class Gating {

        @Test
        @DisplayName("provider none answers 501, reads nothing, spends no budget and calls no provider")
        void noneIs501() {
            StubProvider provider = new StubProvider();
            TranslationService service = new TranslationService(TranslationProperties.disabled(), provider, posts,
                    comments, preferences, limiter, cache, new SimpleMeterRegistry());

            assertThat(service.available()).isFalse();
            assertThat(service.providerName()).isNull();
            assertThatThrownBy(() -> service.translate(principal("en"), TargetType.POST, POST, "en"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_IMPLEMENTED));
            verifyNoInteractions(posts, comments, preferences, limiter);
            assertThat(provider.calls).hasValue(0);
        }

        @Test
        @DisplayName("each provider needs its own prerequisite; an unknown name or http origin is off")
        void prerequisites() {
            assertThat(new TranslationProperties("deepl", null, null, 0, null).configured()).isFalse();
            assertThat(new TranslationProperties("google", null, " ", 0, null).configured()).isFalse();
            assertThat(new TranslationProperties("libretranslate", null, "k", 0, null).configured()).isFalse();
            assertThat(new TranslationProperties("libretranslate", "http://lt.example.org", null, 0, null)
                    .configured()).isFalse();
            assertThat(new TranslationProperties("bing", "https://x.example", "k", 0, null).effectiveProvider())
                    .isEqualTo(TranslationProperties.Provider.NONE);
            assertThat(new TranslationProperties("LibreTranslate", "https://lt.example.org/", null, 0, null)
                    .effectiveBaseUrl()).isEqualTo("https://lt.example.org");
            assertThat(deepl().effectiveBaseUrl()).isEqualTo("https://api-free.deepl.com");
            assertThat(new TranslationProperties("deepl", null, "pro", 0, null).effectiveBaseUrl())
                    .isEqualTo("https://api.deepl.com");
            assertThat(new TranslationProperties("google", null, "k", 0, null).effectiveBaseUrl())
                    .isEqualTo("https://translation.googleapis.com");
            assertThat(new TranslationProperties("libretranslate", "https://lt.example.org:8443", null, 0, null)
                    .effectivePort()).isEqualTo(8443);
        }

        @Test
        @DisplayName("toString never prints the key")
        void keyNeverPrinted() {
            assertThat(deepl().toString()).doesNotContain("secret-key").contains("key=set");
        }

        @Test
        @DisplayName("the factory builds the configured provider")
        void factory() {
            TranslationProvider.Poster poster = (url, headers, body) -> Optional.empty();
            assertThat(TranslationService.providerFor(deepl(), poster, JSON))
                    .isInstanceOf(DeepLTranslationProvider.class);
            assertThat(TranslationService.providerFor(new TranslationProperties("google", null, "k", 0, null),
                    poster, JSON)).isInstanceOf(GoogleTranslationProvider.class);
            assertThat(TranslationService.providerFor(
                    new TranslationProperties("libretranslate", "https://lt.example.org", null, 0, null),
                    poster, JSON)).isInstanceOf(LibreTranslateProvider.class);
            assertThat(TranslationService.providerFor(TranslationProperties.disabled(), poster, JSON)).isNull();
        }

        @Test
        @DisplayName("the outbound port set tolerates the default port being 443 (it once stopped the API booting)")
        void allowedPortsDeduplicates() {
            assertThat(TranslationService.allowedPorts(TranslationProperties.disabled())).containsExactly(443);
            assertThat(TranslationService.allowedPorts(deepl())).containsExactly(443);
            assertThat(TranslationService.allowedPorts(
                    new TranslationProperties("libretranslate", "https://lt.example.org:8443", null, 0, null)))
                    .containsExactly(443, 8443);
        }
    }

    @Nested
    @DisplayName("the read gate")
    class Gate {

        @Test
        @DisplayName("a post the caller cannot read is 404, and nothing is sent to the provider")
        void postRefused() {
            StubProvider provider = new StubProvider();
            TranslationService service = service(deepl(), provider, cache);
            when(posts.readableBy(any(), eq(POST))).thenReturn(Optional.empty());

            assertThatThrownBy(() -> service.translate(principal("en"), TargetType.POST, POST, "en"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
            assertThat(provider.calls).hasValue(0);
        }

        @Test
        @DisplayName("a comment the caller cannot read is 404, and nothing is sent to the provider")
        void commentRefused() {
            StubProvider provider = new StubProvider();
            TranslationService service = service(deepl(), provider, cache);
            when(comments.readableBy(any(), eq(COMMENT))).thenReturn(Optional.empty());

            assertThatThrownBy(() -> service.translate(principal("en"), TargetType.COMMENT, COMMENT, "en"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.COMMENT_NOT_FOUND));
            assertThat(provider.calls).hasValue(0);
            verify(posts, never()).readableBy(any(), any());
        }

        @Test
        @DisplayName("the gate runs before the cache, so a cached translation is not served once access is lost")
        void gateBeforeCache() {
            StubProvider provider = new StubProvider();
            TranslationService service = service(deepl(), provider, cache);
            postReadable("नमस्ते दुनिया", "PUBLIC");
            assertThat(service.translate(principal("en"), TargetType.POST, POST, "en").text())
                    .isEqualTo("[en] नमस्ते दुनिया");

            // Blocked, or the audience narrowed: the same cached entry must not be reachable any more.
            when(posts.readableBy(any(), eq(POST))).thenReturn(Optional.empty());
            assertThatThrownBy(() -> service.translate(principal("en"), TargetType.POST, POST, "en"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
        }

        @Test
        @DisplayName("media-only text is refused as a validation error, not sent")
        void noText() {
            StubProvider provider = new StubProvider();
            TranslationService service = service(deepl(), provider, cache);
            postReadable("   ", "PUBLIC");
            assertThatThrownBy(() -> service.translate(principal("en"), TargetType.POST, POST, "en"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThat(provider.calls).hasValue(0);
        }

        @Test
        @DisplayName("the budget is spent per request on the translation policy")
        void rateLimited() {
            TranslationService service = service(deepl(), new StubProvider(), cache);
            postReadable("hello", "PUBLIC");
            service.translate(principal("en"), TargetType.POST, POST, "hi");
            verify(limiter).consumeOrThrow(eq(RateLimitPolicy.TRANSLATION), any());
            assertThat(RateLimitPolicy.TRANSLATION.failMode()).isEqualTo(RateLimitPolicy.FailMode.OPEN);
        }
    }

    @Nested
    @DisplayName("the cache")
    class Cache {

        @Test
        @DisplayName("the key includes the body hash, never the body")
        void keyIncludesBodyHash() {
            CacheKey original = TranslationService.cacheKey(TargetType.POST, POST, "hello", "hi", "deepl");
            CacheKey same = TranslationService.cacheKey(TargetType.POST, POST, "hello", "hi", "deepl");
            CacheKey edited = TranslationService.cacheKey(TargetType.POST, POST, "hello!", "hi", "deepl");

            assertThat(original).isEqualTo(same);
            assertThat(edited).isNotEqualTo(original);
            assertThat(original.value()).contains(TranslationService.sha256("hello")).doesNotContain(":hello:");
            assertThat(TranslationService.cacheKey(TargetType.POST, POST, "hello", "ta", "deepl"))
                    .isNotEqualTo(original);
            assertThat(TranslationService.cacheKey(TargetType.COMMENT, POST, "hello", "hi", "deepl"))
                    .isNotEqualTo(original);
        }

        @Test
        @DisplayName("a repeat is served from the cache; an edit misses and is translated again")
        void editMisses() {
            StubProvider provider = new StubProvider();
            TranslationService service = service(deepl(), provider, cache);
            postReadable("hello", "PUBLIC");
            service.translate(principal("en"), TargetType.POST, POST, "hi");
            service.translate(principal("en"), TargetType.POST, POST, "hi");
            assertThat(provider.calls).hasValue(1);

            postReadable("hello, edited", "PUBLIC");
            Translation after = service.translate(principal("en"), TargetType.POST, POST, "hi");
            assertThat(provider.calls).hasValue(2);
            assertThat(after.text()).isEqualTo("[hi] hello, edited");
        }

        @Test
        @DisplayName("PRIVATE and CUSTOM text goes only to the short-TTL namespace")
        void restrictedAudience() {
            CachePort port = Mockito.mock(CachePort.class);
            when(port.get(any(), any(), eq(Translation.class))).thenReturn(Optional.empty());
            TranslationService service = service(deepl(), new StubProvider(), port);

            postReadable("secret plans", "CUSTOM");
            service.translate(principal("en"), TargetType.POST, POST, "hi");
            verify(port).put(eq(CacheNamespace.TRANSLATION_RESTRICTED), any(), any(Translation.class));
            verify(port, never()).put(eq(CacheNamespace.TRANSLATION), any(), any());
            assertThat(CacheNamespace.TRANSLATION_RESTRICTED.ttl()).isLessThan(CacheNamespace.TRANSLATION.ttl());
        }

        @Test
        @DisplayName("a comment inherits its post's audience for the namespace")
        void commentUnderPrivatePost() {
            CachePort port = Mockito.mock(CachePort.class);
            when(port.get(any(), any(), eq(Translation.class))).thenReturn(Optional.empty());
            TranslationService service = service(deepl(), new StubProvider(), port);
            when(comments.readableBy(any(), eq(COMMENT)))
                    .thenReturn(Optional.of(new CommentText.ReadableText(COMMENT, POST, "reply")));
            postReadable("post", "PRIVATE");

            Translation result = service.translate(principal("en"), TargetType.COMMENT, COMMENT, "en");
            assertThat(result.text()).isEqualTo("[en] reply");
            verify(port).put(eq(CacheNamespace.TRANSLATION_RESTRICTED), any(), any(Translation.class));
        }
    }

    @Nested
    @DisplayName("languages")
    class Languages {

        @Test
        @DisplayName("defaults to the first content language, then the app language, then English")
        void defaults() {
            TranslationService service = service(deepl(), new StubProvider(), cache);
            assertThat(service.targetLanguageFor(principal("hi-IN"), null)).isEqualTo("hi");
            assertThat(service.targetLanguageFor(principal("xx"), " ")).isEqualTo("en");
            when(preferences.of(USER)).thenReturn(new ContentLanguagePreferences.Preferences(List.of("ta", "en"),
                    true));
            assertThat(service.targetLanguageFor(principal("hi"), null)).isEqualTo("ta");
            assertThat(service.targetLanguageFor(principal("hi"), "pt-BR")).isEqualTo("pt");
        }

        @Test
        @DisplayName("an unsupported explicit language is a validation error")
        void unsupported() {
            TranslationService service = service(deepl(), new StubProvider(), cache);
            assertThatThrownBy(() -> service.targetLanguageFor(principal("en"), "klingon"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        }

        @Test
        @DisplayName("the response carries the detected source language as a primary subtag")
        void response() {
            TranslationService service = service(deepl(), new StubProvider(), cache);
            postReadable("नमस्ते", "PUBLIC");
            Translation result = service.translate(principal("en"), TargetType.POST, POST, null);
            assertThat(result.sourceLanguage()).isEqualTo("hi");
            assertThat(result.targetLanguage()).isEqualTo("en");
            assertThat(result.provider()).isEqualTo("deepl");
        }
    }

    @Nested
    @DisplayName("provider failures")
    class Failures {

        @Test
        @DisplayName("a transport failure, a runtime failure or an empty answer is DEPENDENCY_UNAVAILABLE")
        void mapped() {
            StubProvider provider = new StubProvider();
            provider.failure = new IOException("connect timed out https://api.deepl.com?auth_key=secret");
            TranslationService service = service(deepl(), provider, cache);
            postReadable("hello", "PUBLIC");
            assertThatThrownBy(() -> service.translate(principal("en"), TargetType.POST, POST, "hi"))
                    .isInstanceOfSatisfying(NexoraException.class, e -> {
                        assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE);
                        assertThat(e.getMessage()).doesNotContain("secret");
                    });

            TranslationProvider throwing = new StubProvider() {
                @Override
                public Result translate(String text, String targetLanguage) {
                    throw new IllegalStateException("bad json");
                }
            };
            assertThatThrownBy(() -> service(deepl(), throwing, cache)
                    .translate(principal("en"), TargetType.POST, POST, "hi"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));

            TranslationProvider blank = new StubProvider() {
                @Override
                public Result translate(String text, String targetLanguage) {
                    return new Result(" ", null);
                }
            };
            assertThatThrownBy(() -> service(deepl(), blank, cache)
                    .translate(principal("en"), TargetType.POST, POST, "hi"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        }

        @Test
        @DisplayName("a provider's non-2xx answer surfaces as DEPENDENCY_UNAVAILABLE through the real adapter")
        void non2xx() {
            TranslationProvider adapter = TranslationService.providerFor(deepl(),
                    (url, headers, body) -> Optional.empty(), JSON);
            TranslationService service = service(deepl(), adapter, cache);
            postReadable("hello", "PUBLIC");
            assertThatThrownBy(() -> service.translate(principal("en"), TargetType.POST, POST, "hi"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        }
    }

    @Nested
    @DisplayName("provider adapters")
    class Adapters {

        private record Sent(String url, Map<String, String> headers, String body) {
        }

        @Test
        @DisplayName("DeepL: key in the Authorization header, never the URL; regional target code")
        void deeplAdapter() throws Exception {
            List<Sent> sent = new ArrayList<>();
            TranslationProvider adapter = TranslationService.providerFor(deepl(), (url, headers, body) -> {
                sent.add(new Sent(url, headers, body));
                return Optional.of("""
                        {"translations":[{"detected_source_language":"HI","text":"Hello"}]}""");
            }, JSON);
            TranslationProvider.Result result = adapter.translate("नमस्ते", "en");

            assertThat(result.text()).isEqualTo("Hello");
            assertThat(result.sourceLanguage()).isEqualTo("HI");
            assertThat(sent.get(0).url()).isEqualTo("https://api-free.deepl.com/v2/translate")
                    .doesNotContain("secret");
            assertThat(sent.get(0).headers()).containsEntry("Authorization", "DeepL-Auth-Key secret-key:fx");
            assertThat(JSON.readTree(sent.get(0).body()).path("target_lang").asText()).isEqualTo("EN-US");
        }

        @Test
        @DisplayName("Google: key in X-goog-api-key, plain-text format")
        void googleAdapter() throws Exception {
            List<Sent> sent = new ArrayList<>();
            TranslationProvider adapter = TranslationService.providerFor(
                    new TranslationProperties("google", null, "gkey", 0, null), (url, headers, body) -> {
                        sent.add(new Sent(url, headers, body));
                        return Optional.of("""
                                {"data":{"translations":[{"translatedText":"Hola","detectedSourceLanguage":"en"}]}}""");
                    }, JSON);
            TranslationProvider.Result result = adapter.translate("Hello", "es");

            assertThat(result.text()).isEqualTo("Hola");
            assertThat(sent.get(0).url()).isEqualTo("https://translation.googleapis.com/language/translate/v2");
            assertThat(sent.get(0).headers()).containsEntry("X-goog-api-key", "gkey");
            assertThat(JSON.readTree(sent.get(0).body()).path("format").asText()).isEqualTo("text");
        }

        @Test
        @DisplayName("LibreTranslate: auto-detected source, optional key in the body")
        void libreAdapter() throws Exception {
            List<Sent> sent = new ArrayList<>();
            TranslationProvider adapter = TranslationService.providerFor(
                    new TranslationProperties("libretranslate", "https://lt.example.org", null, 0, null),
                    (url, headers, body) -> {
                        sent.add(new Sent(url, headers, body));
                        return Optional.of("""
                                {"translatedText":"Bonjour","detectedLanguage":{"confidence":90,"language":"en"}}""");
                    }, JSON);
            TranslationProvider.Result result = adapter.translate("Hello", "fr");

            assertThat(result.text()).isEqualTo("Bonjour");
            assertThat(result.sourceLanguage()).isEqualTo("en");
            assertThat(sent.get(0).url()).isEqualTo("https://lt.example.org/translate");
            assertThat(JSON.readTree(sent.get(0).body()).path("source").asText()).isEqualTo("auto");
            assertThat(JSON.readTree(sent.get(0).body()).has("api_key")).isFalse();
        }

        @Test
        @DisplayName("an answer without a translation is an IOException, not a blank result")
        void malformed() {
            TranslationProvider adapter = TranslationService.providerFor(deepl(),
                    (url, headers, body) -> Optional.of("{\"translations\":[]}"), JSON);
            assertThatThrownBy(() -> adapter.translate("x", "en")).isInstanceOf(IOException.class);
        }
    }
}
