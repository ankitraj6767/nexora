package com.nexora.translation.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.comments.api.CommentText;
import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.identity.api.ContentLanguages;
import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.http.SafeHttpClient;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostText;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * "See translation": a post's or comment's text, machine-translated by an optional provider.
 *
 * <h2>Never translate what the reader cannot see</h2>
 * The text is read through {@link PostText} / {@link CommentText}, which run the same gates as the read endpoints —
 * audience, blocks in either direction, custom audiences, held and hidden comments, safety labels, community and
 * approval gates. Anything withheld answers the same {@code 404} an unknown id does, so this endpoint is not an
 * existence oracle and not a way to read a post through a provider. The gate runs on every request, before the
 * cache, so a cached translation cannot outlive a block or an audience change.
 *
 * <h2>Cache, and what is never stored</h2>
 * Results are cached in Redis ({@link CacheNamespace#TRANSLATION}) under the target, the SHA-256 of the body as it is
 * now, the target language and the provider — so an edit misses by construction and needs no invalidation. Text
 * whose audience is {@code PRIVATE} or {@code CUSTOM} (or a comment under such a post) goes in
 * {@link CacheNamespace#TRANSLATION_RESTRICTED}, with a ten-minute TTL. Nothing is written to the database, and the
 * only telemetry is a counter by provider and outcome: no text, no ids, no languages per person.
 *
 * <h2>Honest when off</h2>
 * With no provider configured, {@link #available()} is false, {@code /meta/config} says so, and {@link #translate}
 * answers {@code 501} before reading anything or spending any budget.
 */
@Service
@EnableConfigurationProperties(TranslationProperties.class)
public class TranslationService {

    private static final Logger log = LoggerFactory.getLogger(TranslationService.class);

    /** What can be translated. */
    public enum TargetType { POST, COMMENT }

    private static final Set<String> RESTRICTED_AUDIENCES = Set.of("PRIVATE", "CUSTOM");

    private final TranslationProperties properties;
    private final TranslationProvider provider;
    private final PostText posts;
    private final CommentText comments;
    private final ContentLanguagePreferences preferences;
    private final RateLimiter rateLimiter;
    private final CachePort cache;
    private final MeterRegistry meters;

    @Autowired
    public TranslationService(TranslationProperties properties,
                              PostText posts,
                              CommentText comments,
                              ContentLanguagePreferences preferences,
                              RateLimiter rateLimiter,
                              CachePort cache,
                              ObjectMapper json,
                              ObjectProvider<MeterRegistry> meterProvider) {
        this.properties = properties;
        this.posts = posts;
        this.comments = comments;
        this.preferences = preferences;
        this.rateLimiter = rateLimiter;
        this.cache = cache;
        this.meters = meterProvider.getIfAvailable(SimpleMeterRegistry::new);
        SafeHttpClient http = new SafeHttpClient(meters,
                new SafeHttpClient.Settings(false, allowedPorts(properties), properties.timeout()));
        this.provider = providerFor(properties, http::postJson, json);
        log.info("Translation: {}", properties);
    }

    /** For tests: a provider that never touches the network. */
    TranslationService(TranslationProperties properties, TranslationProvider provider, PostText posts,
                       CommentText comments, ContentLanguagePreferences preferences, RateLimiter rateLimiter,
                       CachePort cache, MeterRegistry meters) {
        this.properties = properties;
        this.provider = properties.configured() ? provider : null;
        this.posts = posts;
        this.comments = comments;
        this.preferences = preferences;
        this.rateLimiter = rateLimiter;
        this.cache = cache;
        this.meters = meters;
    }

    /**
     * 443 plus the configured provider's port. A set, not {@code Set.of(443, port)}: the default port <em>is</em>
     * 443, and {@code Set.of} throws on a duplicate — which stopped the API from booting at all.
     */
    static Set<Integer> allowedPorts(TranslationProperties properties) {
        return java.util.Collections.unmodifiableSet(
                new java.util.LinkedHashSet<>(List.of(443, properties.effectivePort())));
    }

    static TranslationProvider providerFor(TranslationProperties properties, TranslationProvider.Poster poster,
                                           ObjectMapper json) {
        String base = properties.effectiveBaseUrl();
        return switch (properties.effectiveProvider()) {
            case LIBRETRANSLATE -> new LibreTranslateProvider(base, properties.apiKey(), poster, json);
            case DEEPL -> new DeepLTranslationProvider(base, properties.apiKey(), poster, json);
            case GOOGLE -> new GoogleTranslationProvider(base, properties.apiKey(), poster, json);
            case NONE -> null;
        };
    }

    /** Whether translation works on this deployment. What {@code capabilities.translation} reports. */
    public boolean available() {
        return provider != null;
    }

    /** {@code libretranslate}, {@code deepl} or {@code google} for the "Translated by" label; null when off. */
    public String providerName() {
        return provider == null ? null : provider.name();
    }

    /**
     * Translates one post or comment the caller can read.
     *
     * @param targetLanguage an ISO-639-1 code (a BCP-47 tag is reduced to its primary subtag); null for the caller's
     *                       first content language, else their app language, else English
     * @throws NexoraException {@code 501} when no provider is configured; {@code VALIDATION_FAILED} for an unsupported
     *         language, a media-only target or text over the length limit; {@code POST_NOT_FOUND} /
     *         {@code COMMENT_NOT_FOUND} for anything the caller cannot read; {@code RATE_LIMITED};
     *         {@code DEPENDENCY_UNAVAILABLE} when the provider fails
     */
    public Translation translate(NexoraPrincipal actor, TargetType targetType, UUID targetId, String targetLanguage) {
        TranslationProvider active = require();
        if (targetType == null) {
            throw NexoraException.validation("targetType", "REQUIRED", "Choose what to translate.");
        }
        if (targetId == null) {
            throw NexoraException.validation("targetId", "REQUIRED", "Choose what to translate.");
        }
        String target = targetLanguageFor(actor, targetLanguage);
        rateLimiter.consumeOrThrow(RateLimitPolicy.TRANSLATION, RateLimiter.userKey(actor.userId()));

        Source source = read(actor, targetType, targetId);
        if (source.body().isBlank()) {
            throw NexoraException.validation("targetId", "NO_TEXT", "There's no text to translate.");
        }
        if (source.body().codePointCount(0, source.body().length()) > properties.maxChars()) {
            throw NexoraException.validation("targetId", "TOO_LONG", "This is too long to translate.");
        }

        CacheNamespace namespace = source.restricted()
                ? CacheNamespace.TRANSLATION_RESTRICTED : CacheNamespace.TRANSLATION;
        CacheKey key = cacheKey(targetType, targetId, source.body(), target, active.name());
        Optional<Translation> cached = cache.get(namespace, key, Translation.class);
        if (cached.isPresent()) {
            count(active, "cached");
            return cached.get();
        }

        TranslationProvider.Result result;
        try {
            result = active.translate(source.body(), target);
        } catch (IOException | RuntimeException e) {
            throw unavailable(active, e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw unavailable(active, e);
        }
        if (result == null || result.text() == null || result.text().isBlank()) {
            throw unavailable(active, null);
        }

        String detected = ContentLanguages.primarySubtag(result.sourceLanguage());
        Translation translation = new Translation(result.text(),
                detected != null ? detected : ContentLanguages.primarySubtag(source.language()),
                target, active.name());
        cache.put(namespace, key, translation);
        count(active, "translated");
        return translation;
    }

    // ------------------------------------------------------------------ rules (package-visible for tests)

    /**
     * The cache key. The body's SHA-256 is part of it, so an edited post or comment misses and is re-translated
     * without anybody having to remember to evict — and the key never carries the text itself.
     */
    static CacheKey cacheKey(TargetType type, UUID targetId, String body, String targetLanguage, String provider) {
        return CacheKey.of(type.name(), targetId.toString(), sha256(body), targetLanguage, provider);
    }

    static String sha256(String text) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            // Every JDK ships SHA-256; this is unreachable.
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }

    /** An explicit language when valid; otherwise the first content language, the app language, then English. */
    String targetLanguageFor(NexoraPrincipal actor, String requested) {
        if (requested != null && !requested.isBlank()) {
            String code = ContentLanguages.primarySubtag(requested);
            if (!ContentLanguages.isSupported(code)) {
                throw NexoraException.validation("targetLanguage", "UNSUPPORTED",
                        "That language isn't available for translation.");
            }
            return code;
        }
        List<String> reading = preferences.of(actor.userId()).contentLanguages();
        if (!reading.isEmpty() && ContentLanguages.isSupported(reading.get(0))) {
            return reading.get(0);
        }
        String locale = ContentLanguages.primarySubtag(actor.locale());
        return ContentLanguages.isSupported(locale) ? locale : "en";
    }

    private Source read(NexoraPrincipal actor, TargetType type, UUID targetId) {
        return switch (type) {
            case POST -> posts.readableBy(actor, targetId)
                    .map(post -> new Source(post.body(), post.language(),
                            RESTRICTED_AUDIENCES.contains(post.audience())))
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
            case COMMENT -> {
                CommentText.ReadableText comment = comments.readableBy(actor, targetId)
                        .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
                // The comment gate has already cleared the post for this reader; this read is for the post's
                // language hint and audience. Empty only in a race with a deletion or an audience change, which is
                // answered like the comment being gone.
                PostText.ReadableText post = posts.readableBy(actor, comment.postId())
                        .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
                yield new Source(comment.body(), post.language(), RESTRICTED_AUDIENCES.contains(post.audience()));
            }
        };
    }

    private TranslationProvider require() {
        if (provider == null) {
            throw NexoraException.notImplemented("translation");
        }
        return provider;
    }

    private void count(TranslationProvider active, String outcome) {
        meters.counter("nexora_translation_requests_total", "provider", active.name(), "outcome", outcome)
                .increment();
    }

    private NexoraException unavailable(TranslationProvider active, Throwable cause) {
        // Only the exception's type: a message could quote a URL, a key or the text.
        log.warn("Translation via {} failed: {}", active.name(),
                cause == null ? "empty answer" : cause.getClass().getSimpleName());
        count(active, "failed");
        return new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE,
                "Translation isn't responding right now. Please try again.");
    }

    private record Source(String body, String language, boolean restricted) {
        @Override
        public String toString() {
            return "Source[chars=%d, restricted=%s]".formatted(body == null ? 0 : body.length(), restricted);
        }
    }

    // ------------------------------------------------------------------ view

    /**
     * One translation.
     *
     * @param text           the translated text
     * @param sourceLanguage ISO-639-1 code the provider detected, falling back to the post's stored language; null
     *                       when neither is known
     * @param targetLanguage the language translated into
     * @param provider       {@code libretranslate}, {@code deepl} or {@code google}, for the attribution label
     */
    public record Translation(String text, String sourceLanguage, String targetLanguage, String provider) {
        /** Never prints the text. */
        @Override
        public String toString() {
            return "Translation[chars=%d, %s->%s, provider=%s]"
                    .formatted(text == null ? 0 : text.length(), sourceLanguage, targetLanguage, provider);
        }
    }
}
