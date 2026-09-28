package com.nexora.media.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The WebVTT parser: strict on structure, and nothing but timings and plain text survives it.
 */
class WebVttParserTest {

    private static final int MAX_CUES = 50;
    private static final int MAX_CHARS = 200;

    private static WebVttParser.Track parse(String text) {
        return WebVttParser.parse(text.getBytes(StandardCharsets.UTF_8), MAX_CUES, MAX_CHARS);
    }

    private static void refused(String text, String reason) {
        refusedBytes(text.getBytes(StandardCharsets.UTF_8), reason);
    }

    private static void refusedBytes(byte[] bytes, String reason) {
        assertThatThrownBy(() -> WebVttParser.parse(bytes, MAX_CUES, MAX_CHARS))
                .isInstanceOf(WebVttParser.InvalidCaptionException.class)
                .extracting(e -> ((WebVttParser.InvalidCaptionException) e).reason())
                .isEqualTo(reason);
    }

    @Nested
    @DisplayName("valid files")
    class Valid {

        @Test
        @DisplayName("parses cues with and without hours and identifiers, and serialises canonically")
        void basic() {
            WebVttParser.Track track = parse("""
                    WEBVTT - my subtitles
                    Kind: captions

                    1
                    00:01.000 --> 00:04.500
                    Hello there.

                    intro-2
                    00:00:05.000 --> 01:00:06.250 align:start position:10%
                    Second line
                    and a third.
                    """);

            assertThat(track.cues()).hasSize(2);
            assertThat(track.cues().get(0)).isEqualTo(new WebVttParser.Cue(1_000, 4_500, "Hello there."));
            assertThat(track.cues().get(1).startMs()).isEqualTo(5_000);
            assertThat(track.cues().get(1).endMs()).isEqualTo(3_606_250);
            assertThat(track.cues().get(1).text()).isEqualTo("Second line\nand a third.");
            assertThat(track.durationMs()).isEqualTo(3_606_250);
            // Header text, identifiers and cue settings are gone.
            assertThat(track.serialize()).isEqualTo("""
                    WEBVTT

                    00:00:01.000 --> 00:00:04.500
                    Hello there.

                    00:00:05.000 --> 01:00:06.250
                    Second line
                    and a third.
                    """);
        }

        @Test
        @DisplayName("CRLF, lone CR and a byte-order mark are all accepted")
        void lineEndingsAndBom() {
            WebVttParser.Track crlf = parse("\ufeffWEBVTT\r\n\r\n00:01.000 --> 00:02.000\r\nHi\r\n");
            WebVttParser.Track cr = parse("WEBVTT\r\r00:01.000 --> 00:02.000\rHi\r");
            assertThat(crlf.cues()).containsExactly(new WebVttParser.Cue(1000, 2000, "Hi"));
            assertThat(cr.cues()).isEqualTo(crlf.cues());
        }

        @Test
        @DisplayName("NOTE, STYLE and REGION blocks are dropped")
        void presentationalBlocksDropped() {
            WebVttParser.Track track = parse("""
                    WEBVTT

                    STYLE
                    ::cue { background-image: url(https://evil.test/x.png) }

                    REGION
                    id:fred width:40%

                    NOTE this is a comment
                    spanning lines

                    00:01.000 --> 00:02.000 region:fred
                    Hi
                    """);
            assertThat(track.cues()).containsExactly(new WebVttParser.Cue(1000, 2000, "Hi"));
            assertThat(track.serialize()).doesNotContain("STYLE", "REGION", "NOTE", "evil.test", "fred");
        }

        @Test
        @DisplayName("round trip: parsing the serialised file yields the same cues")
        void roundTrip() {
            WebVttParser.Track track = parse("""
                    WEBVTT

                    00:01.000 --> 00:02.000
                    Fish &amp; chips &lt;3 --&gt; yes

                    00:02.000 --> 00:03.000
                    <i>tags</i> & ampersands > here
                    """);
            WebVttParser.Track again = parse(track.serialize());
            assertThat(again.cues()).isEqualTo(track.cues());
            assertThat(track.cues().get(0).text()).isEqualTo("Fish & chips <3 --> yes");
            // Re-escaped on the way out, so the decoded arrow cannot end a cue.
            assertThat(track.serialize()).contains("Fish &amp; chips &lt;3 --&gt; yes");
        }

        @Test
        @DisplayName("an X-TIMESTAMP-MAP header is added for HLS without changing the cues")
        void timestampMap() {
            String stored = parse("WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n").serialize();
            String served = WebVttParser.withTimestampMap(stored, 126_000);
            assertThat(served).startsWith("WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:126000,LOCAL:00:00:00.000\n\n");
            assertThat(parse(served).cues()).isEqualTo(parse(stored).cues());
            assertThat(WebVttParser.withTimestampMap(stored, 0)).isEqualTo(stored);
        }

        @Test
        @DisplayName("cues sharing a start time are in order; a cue of only markup is dropped")
        void equalStartsAndEmptyCues() {
            WebVttParser.Track track = parse("""
                    WEBVTT

                    00:01.000 --> 00:02.000
                    <v Bob></v>

                    00:01.000 --> 00:03.000
                    kept
                    """);
            assertThat(track.cues()).containsExactly(new WebVttParser.Cue(1000, 3000, "kept"));
        }
    }

    @Nested
    @DisplayName("sanitising: plain text only")
    class Sanitising {

        @Test
        @DisplayName("every tag is stripped — voice, class, ruby, inline timestamps, and markup that looks like HTML")
        void tagsStripped() {
            WebVttParser.Track track = parse("""
                    WEBVTT

                    00:01.000 --> 00:05.000
                    <v.loud Bob><c.yellow>Hi</c> <b>there</b> <00:02.000>now</v>
                    <script>alert(1)</script><img src=x onerror=alert(1)>ok
                    <ruby>漢<rt>kan</rt></ruby>
                    """);
            assertThat(track.cues().getFirst().text()).isEqualTo("Hi there now\nalert(1)ok\n漢kan");
            assertThat(track.serialize()).doesNotContain("<", "script>", "onerror");
        }

        @Test
        @DisplayName("an unterminated tag swallows the rest of its line, as the WebVTT tokenizer does")
        void unterminatedTag() {
            assertThat(WebVttParser.sanitiseLine("before <c.x never closed")).isEqualTo("before ");
        }

        @Test
        @DisplayName("character references are decoded once; unknown ones stay literal and are escaped on output")
        void references() {
            assertThat(WebVttParser.sanitiseLine("&lt;b&gt; &#65;&#x42; &bogus; &amp;lt;"))
                    .isEqualTo("<b> AB &bogus; &lt;");
            // A reference to a control character or a surrogate decodes to nothing usable.
            assertThat(WebVttParser.sanitiseLine("a&#0;b&#xD800;c&#7;d")).isEqualTo("a&#0;b&#xD800;cd");
        }

        @Test
        @DisplayName("control characters and bidi overrides are removed; LRM/RLM kept; tabs become spaces")
        void controlsRemoved() {
            String hostile = "a\u202Egnp.exe\u202C b\u2066c\u2069 \u200Fok\u0007\u009B\tend";
            assertThat(WebVttParser.sanitiseLine(hostile)).isEqualTo("agnp.exe bc \u200Fok end");
        }
    }

    @Nested
    @DisplayName("hostile and malformed input is refused")
    class Refused {

        @ParameterizedTest(name = "[{index}] {1}")
        @CsvSource(delimiter = '|', value = {
                "''                                                   | EMPTY",
                "'webvtt\\n\\n00:01.000 --> 00:02.000\\nx'                 | MISSING_HEADER",
                "'WEBVTTX\\n\\n00:01.000 --> 00:02.000\\nx'                | MISSING_HEADER",
                "'<html>WEBVTT'                                       | MISSING_HEADER",
                "'WEBVTT\\n00:01.000 --> 00:02.000\\nx'                   | HEADER_NOT_TERMINATED",
                "'WEBVTT\\n\\n00:01 --> 00:02.000\\nx'                     | BAD_TIMING",
                "'WEBVTT\\n\\n00:01.00 --> 00:02.000\\nx'                  | BAD_TIMING",
                "'WEBVTT\\n\\n00:60.000 --> 01:02.000\\nx'                 | BAD_TIMING",
                "'WEBVTT\\n\\n00:00:01.000 -> 00:02.000\\nx'               | BAD_BLOCK",
                "'WEBVTT\\n\\n1:00:01.000 --> 1:00:02.000\\nx'             | BAD_TIMING",
                "'WEBVTT\\n\\n00:01.000 --> 00:02.000x\\nx'                | BAD_TIMING",
                "'WEBVTT\\n\\n1000000000:00:01.000 --> 00:02.000\\nx'      | BAD_TIMING",
                "'WEBVTT\\n\\n100:00:01.000 --> 100:00:02.000\\nx'         | BAD_TIMING",
                "'WEBVTT\\n\\n-00:01.000 --> 00:02.000\\nx'                | BAD_TIMING",
                "'WEBVTT\\n\\n00:02.000 --> 00:02.000\\nx'                 | END_BEFORE_START",
                "'WEBVTT\\n\\n00:03.000 --> 00:02.000\\nx'                 | END_BEFORE_START",
                "'WEBVTT\\n\\n00:05.000 --> 00:06.000\\na\\n\\n00:01.000 --> 00:02.000\\nb' | OUT_OF_ORDER",
                "'WEBVTT\\n\\n00:01.000 --> 00:02.000\\na\\n00:02.000 --> 00:03.000\\nb' | ARROW_IN_TEXT",
                "'WEBVTT\\n\\nNOTE a --> b\\n\\n00:01.000 --> 00:02.000\\nx' | ARROW_IN_NOTE",
                "'WEBVTT\\n\\nidentifier\\nno timing here'               | BAD_BLOCK",
                "'WEBVTT\\n\\n'                                         | NO_CUES",
                "'WEBVTT\\n\\n00:01.000 --> 00:02.000\\n<b></b>'         | NO_CUES",
        })
        void structural(String text, String reason) {
            refused(text.replace("\\n", "\n"), reason);
        }

        @Test
        @DisplayName("a NUL anywhere is refused")
        void nul() {
            refused("WEBVTT\n\n00:01.000 --> 00:02.000\na\u0000b\n", "NUL");
        }

        @Test
        @DisplayName("invalid UTF-8 (an overlong encoding, a lone continuation byte, a UTF-16 file) is refused")
        void notUtf8() {
            refusedBytes(new byte[]{'W', 'E', 'B', 'V', 'T', 'T', '\n', '\n', (byte) 0xC0, (byte) 0xAF}, "NOT_UTF8");
            refusedBytes(new byte[]{'W', 'E', 'B', 'V', 'T', 'T', '\n', (byte) 0x80}, "NOT_UTF8");
            refusedBytes("WEBVTT\n\n00:01.000 --> 00:02.000\nx".getBytes(StandardCharsets.UTF_16), "NOT_UTF8");
        }

        @Test
        @DisplayName("more cues than the ceiling is refused, not truncated")
        void tooManyCues() {
            StringBuilder file = new StringBuilder("WEBVTT\n");
            for (int i = 0; i <= MAX_CUES; i++) {
                file.append('\n').append(WebVttParser.timestamp(i * 1000L)).append(" --> ")
                        .append(WebVttParser.timestamp(i * 1000L + 500)).append("\ncue ").append(i).append('\n');
            }
            refused(file.toString(), "TOO_MANY_CUES");
        }

        @Test
        @DisplayName("a cue longer than the ceiling after tag stripping is refused")
        void cueTooLong() {
            refused("WEBVTT\n\n00:01.000 --> 00:02.000\n" + "x".repeat(MAX_CHARS + 1) + "\n", "CUE_TOO_LONG");
            // Tags do not count towards it.
            assertThat(parse("WEBVTT\n\n00:01.000 --> 00:02.000\n" + "<b>".repeat(500) + "x\n").cues())
                    .hasSize(1);
        }

        @Test
        @DisplayName("an absurdly long line is refused early")
        void lineTooLong() {
            refused("WEBVTT\n\n00:01.000 --> 00:02.000\n" + "<".repeat(WebVttParser.MAX_LINE_CHARS + 1),
                    "LINE_TOO_LONG");
        }

        @Test
        @DisplayName("an over-long identifier is refused")
        void identifierTooLong() {
            refused("WEBVTT\n\n" + "i".repeat(300) + "\n00:01.000 --> 00:02.000\nx\n", "IDENTIFIER_TOO_LONG");
        }

        @Test
        @DisplayName("pathological nesting and entity soup parse in linear time and yield plain text")
        void pathological() {
            String soup = "<".repeat(2000) + "&".repeat(1000) + "&amp;".repeat(200);
            WebVttParser.Track track = parse("WEBVTT\n\n00:01.000 --> 00:02.000\nok " + soup.substring(0, 3000)
                    + "\n");
            assertThat(track.cues().getFirst().text()).isEqualTo("ok");
            WebVttParser.Track ampersands = parse("WEBVTT\n\n00:01.000 --> 00:02.000\n" + "&".repeat(150) + "\n");
            assertThat(ampersands.serialize()).contains("&amp;".repeat(150));
        }
    }
}
