package com.nexora.media.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.media.api.MediaView;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.http.SafeHttpClient;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The GIF provider proxy: configuration gating, the CDN host allow-list, and the import controls.
 *
 * <p>No network: the catalogue is fed canned provider JSON and the downloader is a stub that records what it was
 * asked for, so the tests assert the exact predicate the real {@code SafeHttpClient.getBytes} would apply to every
 * redirect hop.
 */
@DisplayName("media: GIF search provider")
class GifServiceTest {

    private static final UUID USER = Uuid7.generate();
    private static final byte[] GIF = {'G', 'I', 'F', '8', '9', 'a', 1, 2, 3, 4};
    private static final ObjectMapper JSON = new ObjectMapper();

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(USER, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }

    private static GifProperties tenor() {
        return new GifProperties("tenor", "tenor-key", null, null, 0, null);
    }

    @Nested
    @DisplayName("configuration gating")
    class Gating {

        @Test
        @DisplayName("none, an unknown provider, or a provider without its key is off")
        void offUnlessKeyed() {
            assertThat(GifProperties.disabled().configured()).isFalse();
            assertThat(new GifProperties("tenor", " ", null, "giphy-key", 0, null).configured()).isFalse();
            assertThat(new GifProperties("giphy", "tenor-key", null, null, 0, null).configured()).isFalse();
            assertThat(new GifProperties("imgur", "k", null, "k", 0, null).effectiveProvider())
                    .isEqualTo(GifProperties.Provider.NONE);
            assertThat(new GifProperties("TENOR", "k", null, null, 0, null).effectiveProvider())
                    .isEqualTo(GifProperties.Provider.TENOR);
            assertThat(new GifProperties("giphy", null, null, "k", 0, null).effectiveProvider())
                    .isEqualTo(GifProperties.Provider.GIPHY);
        }

        @Test
        @DisplayName("the ceiling and timeout are clamped, and toString never prints a key")
        void clamps() {
            GifProperties properties = new GifProperties("tenor", "secret-key", "client", null,
                    Long.MAX_VALUE, java.time.Duration.ofMinutes(5));
            assertThat(properties.maxBytes()).isEqualTo(25L * 1024 * 1024);
            assertThat(properties.timeout()).isEqualTo(java.time.Duration.ofSeconds(10));
            assertThat(properties.toString()).doesNotContain("secret-key");
            assertThat(GifProperties.disabled().maxBytes()).isEqualTo(8L * 1024 * 1024);
        }

        @Test
        @DisplayName("with no provider every endpoint answers 501, spends no quota and makes no request")
        void disabledIsHonest() {
            RateLimiter limiter = Mockito.mock(RateLimiter.class);
            MediaService media = Mockito.mock(MediaService.class);
            GifCatalogue catalogue = Mockito.mock(GifCatalogue.class);
            GifService service = new GifService(GifProperties.disabled(), media, limiter, catalogue,
                    (url, max, hosts, types) -> {
                        throw new AssertionError("no download when disabled");
                    });

            assertThat(service.available()).isFalse();
            assertThat(service.providerName()).isNull();
            for (Runnable call : List.<Runnable>of(
                    () -> service.search(principal(), "cats", null, 10),
                    () -> service.trending(principal(), null, 10),
                    () -> service.importGif(principal(), "123"))) {
                assertThatThrownBy(call::run).isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_IMPLEMENTED));
            }
            verifyNoInteractions(limiter, media, catalogue);
        }

        @Test
        @DisplayName("the real constructor builds the configured provider's catalogue")
        void factory() {
            assertThat(GifService.catalogueFor(tenor(), url -> Optional.empty(), JSON))
                    .isInstanceOf(TenorGifCatalogue.class);
            assertThat(GifService.catalogueFor(new GifProperties("giphy", null, null, "k", 0, null),
                    url -> Optional.empty(), JSON)).isInstanceOf(GiphyGifCatalogue.class);
            assertThat(GifService.catalogueFor(GifProperties.disabled(), url -> Optional.empty(), JSON)).isNull();
        }
    }

    @Nested
    @DisplayName("the CDN host allow-list")
    class Hosts {

        private final GifCatalogue tenorCatalogue = new TenorGifCatalogue("k", null, url -> Optional.empty(), JSON);
        private final GifCatalogue giphyCatalogue = new GiphyGifCatalogue("k", url -> Optional.empty(), JSON);

        @Test
        @DisplayName("admits exactly the provider's media hosts over https on the default port")
        void exactHosts() {
            assertThat(GifCatalogue.onHosts("https://media.tenor.com/abc/tenor.gif", tenorCatalogue.mediaHosts()))
                    .isTrue();
            assertThat(GifCatalogue.onHosts("https://MEDIA1.tenor.com/x.gif", tenorCatalogue.mediaHosts())).isTrue();
            assertThat(GifCatalogue.onHosts("https://media2.giphy.com/media/x/giphy.gif?cid=1",
                    giphyCatalogue.mediaHosts())).isTrue();
        }

        @Test
        @DisplayName("refuses look-alikes, other providers, http, userinfo, odd ports and garbage")
        void refusesEverythingElse() {
            Set<String> hosts = tenorCatalogue.mediaHosts();
            for (String url : List.of(
                    "http://media.tenor.com/x.gif",
                    "https://media.tenor.com.evil.example/x.gif",
                    "https://evilmedia.tenor.com/x.gif",
                    "https://tenor.com/x.gif",
                    "https://media.giphy.com/x.gif",
                    "https://user@media.tenor.com/x.gif",
                    "https://media.tenor.com:8443/x.gif",
                    "https://169.254.169.254/latest/meta-data",
                    "file:///etc/passwd",
                    "not a url",
                    "")) {
                assertThat(GifCatalogue.onHosts(url, hosts)).as(url).isFalse();
            }
            assertThat(GifCatalogue.onHosts(null, hosts)).isFalse();
        }

        @Test
        @DisplayName("the per-hop predicate handed to the downloader is exact-match")
        void predicate() {
            Predicate<String> allowed = GifService.allowedHosts(giphyCatalogue);
            assertThat(allowed.test("i.giphy.com")).isTrue();
            assertThat(allowed.test("I.GIPHY.COM")).isTrue();
            assertThat(allowed.test("giphy.com")).isFalse();
            assertThat(allowed.test("media.giphy.com.attacker.net")).isFalse();
            assertThat(allowed.test("localhost")).isFalse();
            assertThat(allowed.test(null)).isFalse();
        }

        @Test
        @DisplayName("search results whose preview is off the provider's CDN are dropped, and strict safe-search is sent")
        void offHostPreviewsDropped() throws Exception {
            List<String> asked = new ArrayList<>();
            GifCatalogue catalogue = new TenorGifCatalogue("k", null, url -> {
                asked.add(url);
                return Optional.of("""
                        {"results":[
                          {"id":"111","content_description":"cat",
                           "media_formats":{"tinygif":{"url":"https://media.tenor.com/a/tiny.gif","dims":[220,124]},
                                            "gif":{"url":"https://media.tenor.com/a/full.gif","dims":[498,280]}}},
                          {"id":"222","media_formats":{"tinygif":{"url":"https://attacker.example/x.gif","dims":[1,1]}}},
                          {"id":"../../etc","media_formats":{"tinygif":{"url":"https://media.tenor.com/b.gif"}}}
                        ],"next":"CAgQAA"}
                        """);
            }, JSON);

            GifService.Page page = catalogue.search("cat & dog", null, 24);
            assertThat(page.items()).extracting(GifService.Gif::id).containsExactly("111");
            assertThat(page.items().get(0).previewWidth()).isEqualTo(220);
            assertThat(page.items().get(0).width()).isEqualTo(498);
            assertThat(page.nextCursor()).isEqualTo("CAgQAA");
            assertThat(asked).singleElement().satisfies(url -> {
                assertThat(url).startsWith("https://tenor.googleapis.com/v2/search?");
                assertThat(url).contains("contentfilter=high").contains("q=cat+%26+dog");
            });
        }

        @Test
        @DisplayName("Giphy pages by offset with rating=g and stops at the provider's ceiling")
        void giphyPaging() throws Exception {
            List<String> asked = new ArrayList<>();
            GifCatalogue catalogue = new GiphyGifCatalogue("k", url -> {
                asked.add(url);
                return Optional.of("""
                        {"data":[{"id":"abc","title":"hi","images":{
                           "fixed_width_small":{"url":"https://media0.giphy.com/s.gif","width":"100","height":"50"},
                           "original":{"url":"https://media0.giphy.com/o.gif","width":"480","height":"240"}}}],
                         "pagination":{"total_count":100,"count":1,"offset":24}}
                        """);
            }, JSON);
            GifService.Page page = catalogue.trending("24", 1);
            assertThat(page.items()).singleElement().satisfies(gif -> {
                assertThat(gif.previewWidth()).isEqualTo(100);
                assertThat(gif.height()).isEqualTo(240);
            });
            assertThat(page.nextCursor()).isEqualTo("25");
            assertThat(asked.get(0)).contains("rating=g").contains("offset=24");
        }
    }

    @Nested
    @DisplayName("import")
    class Import {

        private final RateLimiter limiter = Mockito.mock(RateLimiter.class);
        private final MediaService media = Mockito.mock(MediaService.class);
        private final GifCatalogue catalogue = Mockito.mock(GifCatalogue.class);

        private record Asked(String url, long max, Predicate<String> hosts, Set<String> types) {
        }

        private final List<Asked> asked = new ArrayList<>();

        private GifService service(Optional<SafeHttpClient.FetchedBytes> answer) {
            when(catalogue.mediaHosts()).thenReturn(TenorGifCatalogue.MEDIA_HOSTS);
            when(catalogue.name()).thenReturn("tenor");
            return new GifService(tenor(), media, limiter, catalogue, (url, max, hosts, types) -> {
                asked.add(new Asked(url, max, hosts, types));
                return answer;
            });
        }

        @Test
        @DisplayName("resolves the id server-side, downloads under the allow-list, and stores through the pipeline")
        void happyPath() throws Exception {
            GifService service = service(Optional.of(new SafeHttpClient.FetchedBytes(GIF, "image/gif")));
            when(catalogue.resolve("123")).thenReturn(Optional.of(
                    new GifCatalogue.Download("123", "https://media.tenor.com/x/full.gif", 10)));
            MediaView view = Mockito.mock(MediaView.class);
            when(media.importFetched(any(), eq(GIF), eq("image/gif"))).thenReturn(view);

            assertThat(service.importGif(principal(), "123")).isSameAs(view);
            verify(limiter).consumeOrThrow(eq(RateLimitPolicy.UPLOAD_TICKET), any());
            assertThat(asked).singleElement().satisfies(call -> {
                assertThat(call.url()).isEqualTo("https://media.tenor.com/x/full.gif");
                assertThat(call.max()).isEqualTo(tenor().maxBytes());
                assertThat(call.types()).containsExactly("image/gif");
                assertThat(call.hosts().test("media.tenor.com")).isTrue();
                assertThat(call.hosts().test("attacker.example")).isFalse();
            });
        }

        @Test
        @DisplayName("an id that is not a provider token is refused before anything is spent or fetched")
        void refusesUrlShapedIds() {
            GifService service = service(Optional.empty());
            for (String id : List.of("https://media.tenor.com/x.gif", "../x", "a b", "x".repeat(65), "")) {
                assertThatThrownBy(() -> service.importGif(principal(), id)).isInstanceOf(NexoraException.class);
            }
            verifyNoInteractions(limiter, media);
            assertThat(asked).isEmpty();
        }

        @Test
        @DisplayName("a provider download URL off its media hosts is refused without fetching")
        void offHostDownloadRefused() throws Exception {
            GifService service = service(Optional.empty());
            when(catalogue.resolve("123")).thenReturn(Optional.of(
                    new GifCatalogue.Download("123", "https://169.254.169.254/latest", 0)));

            assertThatThrownBy(() -> service.importGif(principal(), "123"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.MEDIA_REJECTED));
            assertThat(asked).isEmpty();
            verify(media, never()).importFetched(any(), any(), any());
        }

        @Test
        @DisplayName("bytes that are not a GIF are refused even when the CDN says image/gif")
        void sniffs() throws Exception {
            GifService service = service(Optional.of(
                    new SafeHttpClient.FetchedBytes("<html>".getBytes(), "image/gif")));
            when(catalogue.resolve("123")).thenReturn(Optional.of(
                    new GifCatalogue.Download("123", "https://media.tenor.com/x.gif", 0)));

            assertThatThrownBy(() -> service.importGif(principal(), "123"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.MEDIA_REJECTED));
            verify(media, never()).importFetched(any(), any(), any());
        }

        @Test
        @DisplayName("an unknown id is MEDIA_NOT_FOUND; a declared size over the ceiling is PAYLOAD_TOO_LARGE")
        void notFoundAndTooLarge() throws Exception {
            GifService service = service(Optional.empty());
            when(catalogue.resolve("404")).thenReturn(Optional.empty());
            when(catalogue.resolve("big")).thenReturn(Optional.of(
                    new GifCatalogue.Download("big", "https://media.tenor.com/big.gif", Long.MAX_VALUE)));

            assertThatThrownBy(() -> service.importGif(principal(), "404"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.MEDIA_NOT_FOUND));
            assertThatThrownBy(() -> service.importGif(principal(), "big"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.PAYLOAD_TOO_LARGE));
            assertThat(asked).isEmpty();
        }

        @Test
        @DisplayName("a provider outage is DEPENDENCY_UNAVAILABLE, not an empty page")
        void outage() throws Exception {
            GifService service = service(Optional.empty());
            when(catalogue.search(any(), any(), Mockito.anyInt())).thenThrow(new IOException("boom"));
            assertThatThrownBy(() -> service.search(principal(), "cats", null, 10))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
            verify(limiter).consumeOrThrow(eq(RateLimitPolicy.GIF_SEARCH), any());
        }

        @Test
        @DisplayName("GIF signatures: 87a and 89a only")
        void signature() {
            assertThat(GifService.isGif(GIF)).isTrue();
            assertThat(GifService.isGif(new byte[]{'G', 'I', 'F', '8', '7', 'a'})).isTrue();
            assertThat(GifService.isGif(new byte[]{'G', 'I', 'F', '8', '8', 'a'})).isFalse();
            assertThat(GifService.isGif(new byte[]{'G', 'I', 'F'})).isFalse();
            assertThat(GifService.isGif(null)).isFalse();
        }
    }
}
