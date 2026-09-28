package com.nexora.posts.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.net.URI;
import java.time.Duration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

/**
 * The link-preview parser and URL rules, fed mostly hostile input.
 *
 * <p>The page is written by whoever controls the linked site. So the cases below are less "does it read Open Graph"
 * — one test covers that — than "what can a hostile page make it believe, and can it make it slow".
 */
class LinkPreviewParserTest {

    private static final URI PAGE = URI.create("https://news.example.com/articles/42");

    @Nested
    @DisplayName("ordinary pages")
    class Ordinary {

        @Test
        @DisplayName("reads og:title, og:description, og:image and og:site_name")
        void readsOpenGraph() {
            LinkPreviewParser.Parsed parsed = LinkPreviewParser.parse("""
                    <!doctype html><html><head>
                    <meta charset="utf-8">
                    <title>Fallback title</title>
                    <meta property="og:title" content="The real title">
                    <meta property="og:description" content="What it is about">
                    <meta property="og:image" content="https://cdn.example.com/a.jpg">
                    <meta property="og:site_name" content="Example News">
                    </head><body>ignored</body></html>
                    """, PAGE);

            assertThat(parsed.title()).isEqualTo("The real title");
            assertThat(parsed.description()).isEqualTo("What it is about");
            assertThat(parsed.imageUrl()).isEqualTo("https://cdn.example.com/a.jpg");
            assertThat(parsed.siteName()).isEqualTo("Example News");
        }

        @Test
        @DisplayName("falls back to <title> and the meta description")
        void fallsBack() {
            LinkPreviewParser.Parsed parsed = LinkPreviewParser.parse(
                    "<head><TITLE> A  plain\n page </TITLE><meta name=description content=Short></head>", PAGE);

            assertThat(parsed.title()).isEqualTo("A plain page");
            assertThat(parsed.description()).isEqualTo("Short");
            assertThat(parsed.imageUrl()).isNull();
        }

        @Test
        @DisplayName("is case-insensitive about tags and keys, and accepts single quotes and unquoted values")
        void tolerantSyntax() {
            LinkPreviewParser.Parsed parsed = LinkPreviewParser.parse(
                    "<HEAD><META PROPERTY='OG:TITLE' CONTENT='Loud'/><meta property=og:site_name content=Site>",
                    PAGE);

            assertThat(parsed.title()).isEqualTo("Loud");
            assertThat(parsed.siteName()).isEqualTo("Site");
        }

        @Test
        @DisplayName("resolves a relative or protocol-relative og:image against the page")
        void resolvesImage() {
            assertThat(LinkPreviewParser.parse("<meta property=og:title content=t>"
                    + "<meta property=og:image content=\"/img/cover.png\">", PAGE).imageUrl())
                    .isEqualTo("https://news.example.com/img/cover.png");
            assertThat(LinkPreviewParser.parse("<meta property=og:title content=t>"
                    + "<meta property=og:image content=\"//cdn.example.org/x.png\">", PAGE).imageUrl())
                    .isEqualTo("https://cdn.example.org/x.png");
        }

        @Test
        @DisplayName("a page with nothing to show is empty, so the row settles as FAILED rather than a blank card")
        void emptyPage() {
            assertThat(LinkPreviewParser.parse("<html><head></head><body>hi</body></html>", PAGE).isEmpty())
                    .isTrue();
            assertThat(LinkPreviewParser.parse("", PAGE).isEmpty()).isTrue();
            assertThat(LinkPreviewParser.parse(null, PAGE).isEmpty()).isTrue();
            assertThat(LinkPreviewParser.parse("{\"not\":\"html\"}", PAGE).isEmpty()).isTrue();
        }
    }

    @Nested
    @DisplayName("hostile pages")
    class Hostile {

        @Test
        @DisplayName("a meta tag inside a script, a comment, or a style is not believed")
        void rawTextAndCommentsAreSkipped() {
            LinkPreviewParser.Parsed parsed = LinkPreviewParser.parse("""
                    <head>
                    <script>document.write('<meta property="og:title" content="from script">')</script>
                    <!-- <meta property="og:title" content="from comment"> -->
                    <style>/* <meta property="og:title" content="from style"> */</style>
                    <meta property="og:title" content="genuine">
                    </head>
                    """, PAGE);

            assertThat(parsed.title()).isEqualTo("genuine");
        }

        @Test
        @DisplayName("nothing after </head> or <body> counts — that is where the site's user content lives")
        void bodyIsIgnored() {
            assertThat(LinkPreviewParser.parse("<head></head><meta property=og:title content=late>", PAGE).title())
                    .isNull();
            assertThat(LinkPreviewParser.parse("<body><meta property=og:title content=forum-comment>", PAGE)
                    .title()).isNull();
        }

        @Test
        @DisplayName("the first og:title wins, so a later tag cannot override the real one")
        void firstWins() {
            assertThat(LinkPreviewParser.parse("<meta property=og:title content=first>"
                    + "<meta property=og:title content=second>", PAGE).title()).isEqualTo("first");
        }

        @Test
        @DisplayName("javascript:, data: and plain-http images are dropped; credentials in an image URL too")
        void unsafeImagesAreDropped() {
            for (String image : new String[] {
                    "javascript:alert(1)",
                    "data:image/png;base64,AAAA",
                    "http://cdn.example.com/a.jpg",
                    "https://user:pass@cdn.example.com/a.jpg",
                    "ftp://cdn.example.com/a.jpg",
                    "https://" + "a".repeat(3000) + ".example.com/x.png"}) {
                LinkPreviewParser.Parsed parsed = LinkPreviewParser.parse(
                        "<meta property=og:title content=t><meta property=og:image content=\"" + image + "\">",
                        PAGE);
                assertThat(parsed.imageUrl()).as(image).isNull();
            }
        }

        @Test
        @DisplayName("markup in a value is decoded to text, never kept as markup, and controls and bidi overrides go")
        void textIsSanitised() {
            LinkPreviewParser.Parsed parsed = LinkPreviewParser.parse(
                    "<meta property=og:title content=\"&lt;script&gt;x&lt;/script&gt; &amp; \u202Egnp.exe\u0000\">",
                    PAGE);

            // Plain text: the characters of a tag, which the client renders as text like a post body.
            assertThat(parsed.title()).isEqualTo("<script>x</script> & gnp.exe");
            assertThat(parsed.title()).doesNotContain("\u202E").doesNotContain("\u0000");
        }

        @Test
        @DisplayName("numeric references to controls, surrogates or beyond U+10FFFF decode to nothing")
        void badNumericReferences() {
            assertThat(LinkPreviewParser.decodeEntities("a&#0;b&#x7;c&#xD800;d&#x110000;e&#65;"))
                    .isEqualTo("abcdeA");
            assertThat(LinkPreviewParser.decodeEntities("&unknown; &#99999999999; &#xZZ;"))
                    .isEqualTo("&unknown; &#99999999999; &#xZZ;");
        }

        @Test
        @DisplayName("over-long values are truncated to the column in code points, with an ellipsis, never mid-pair")
        void truncates() {
            String longTitle = "😀".repeat(400);
            LinkPreviewParser.Parsed parsed = LinkPreviewParser.parse(
                    "<meta property=og:title content=\"" + longTitle + "\">", PAGE);

            assertThat(parsed.title().codePointCount(0, parsed.title().length()))
                    .isEqualTo(LinkPreviewParser.TITLE_MAX);
            assertThat(parsed.title()).endsWith("…");
            assertThat(Character.isHighSurrogate(parsed.title().charAt(parsed.title().length() - 2))).isFalse();
        }

        @Test
        @DisplayName("text exactly at the limit is not marked as cut")
        void exactLimitIsNotCut() {
            String exact = "a".repeat(LinkPreviewParser.SITE_NAME_MAX);
            assertThat(LinkPreviewParser.clean(exact, LinkPreviewParser.SITE_NAME_MAX)).isEqualTo(exact);
        }

        @Test
        @DisplayName("an unterminated quote or comment stops the scan without throwing, keeping what came before")
        void unterminatedConstructs() {
            assertThat(LinkPreviewParser.parse(
                    "<meta property=og:title content=kept><meta property=og:description content=\"never closed",
                    PAGE).title()).isEqualTo("kept");
            assertThatCode(() -> LinkPreviewParser.parse("<meta property=og:title content=x><!-- forever", PAGE))
                    .doesNotThrowAnyException();
            assertThatCode(() -> LinkPreviewParser.parse("<script>never closed <meta", PAGE))
                    .doesNotThrowAnyException();
            assertThatCode(() -> LinkPreviewParser.parse("<<<<>>>><!<?</", PAGE)).doesNotThrowAnyException();
        }

        @Test
        @DisplayName("pathological input finishes in linear time")
        void boundedTime() {
            // Each is a shape that makes a naive or backtracking parser quadratic or worse: runs of '<', a tag with
            // an enormous number of attributes, and thousands of unclosed comment openers.
            String angles = "<".repeat(600_000);
            String attributes = "<meta " + "a=b ".repeat(200_000) + ">";
            String comments = "<!-".repeat(200_000);
            String scripts = "<script>" + "</scrip".repeat(60_000);

            assertTimeoutPreemptively(Duration.ofSeconds(2), () -> {
                LinkPreviewParser.parse(angles, PAGE);
                LinkPreviewParser.parse(attributes, PAGE);
                LinkPreviewParser.parse(comments, PAGE);
                LinkPreviewParser.parse(scripts, PAGE);
            });
        }

        @Test
        @DisplayName("only the scan window is examined, so a title placed past it is not found")
        void scanWindowIsBounded() {
            String padding = " ".repeat(LinkPreviewParser.MAX_SCAN);
            assertThat(LinkPreviewParser.parse(padding + "<title>too deep</title>", PAGE).title()).isNull();
        }
    }

    @Nested
    @DisplayName("URL rules")
    class Urls {

        @Test
        @DisplayName("normalises scheme and host case, the default port and the fragment; keeps path and query")
        void normalises() {
            assertThat(LinkPreviewUrls.normalise("HTTPS://Example.COM:443/A/b?q=1#frag"))
                    .contains("https://example.com/A/b?q=1");
            assertThat(LinkPreviewUrls.normalise("http://example.com")).contains("http://example.com/");
            assertThat(LinkPreviewUrls.normalise("https://example.com:8443/x")).contains("https://example.com:8443/x");
        }

        @Test
        @DisplayName("refuses what is not an absolute http(s) URL with a host and no credentials")
        void refuses() {
            assertThat(LinkPreviewUrls.normalise("javascript:alert(1)")).isEmpty();
            assertThat(LinkPreviewUrls.normalise("ftp://example.com/")).isEmpty();
            assertThat(LinkPreviewUrls.normalise("https://user:pw@example.com/")).isEmpty();
            assertThat(LinkPreviewUrls.normalise("/relative")).isEmpty();
            assertThat(LinkPreviewUrls.normalise("https://" + "a".repeat(2100) + ".com")).isEmpty();
            assertThat(LinkPreviewUrls.normalise(null)).isEmpty();
        }

        @Test
        @DisplayName("an http link is fetched over https, never in the clear")
        void upgradesToHttps() {
            assertThat(LinkPreviewUrls.fetchUrl("http://example.com/a")).isEqualTo("https://example.com/a");
            assertThat(LinkPreviewUrls.fetchUrl("https://example.com/a")).isEqualTo("https://example.com/a");
        }

        @Test
        @DisplayName("equal links hash equal, so two posts share one preview row")
        void hashIsStable() {
            String a = LinkPreviewUrls.normalise("https://EXAMPLE.com/a#x").orElseThrow();
            String b = LinkPreviewUrls.normalise("https://example.com/a").orElseThrow();
            assertThat(LinkPreviewUrls.hash(a)).isEqualTo(LinkPreviewUrls.hash(b)).hasSize(32);
        }
    }
}
