package com.nexora.media.domain;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Parses a WebVTT caption file strictly and reduces it to plain-text cues.
 *
 * <h2>What survives</h2>
 * Only cue timings and cue text. The header text, cue identifiers, cue settings (position, line, alignment, region),
 * {@code NOTE}, {@code STYLE} and {@code REGION} blocks are all dropped, and every tag in the cue text ({@code <v>},
 * {@code <c.class>}, {@code <i>}, {@code <ruby>}, inline timestamps) is stripped. What is stored and served is a file
 * this class wrote: {@code WEBVTT}, a blank line, and cues of {@code HH:MM:SS.mmm --> HH:MM:SS.mmm} plus escaped text.
 * So nothing a client uploaded reaches a player except characters of text — no CSS (STYLE blocks are a CSS injection
 * surface in some players), no class names, no markup.
 *
 * <h2>What is refused, not repaired</h2>
 * Invalid UTF-8, NUL, a missing {@code WEBVTT} signature, a header not ended by a blank line, a malformed timestamp,
 * an end at or before its start, cues out of start order, {@code -->} inside cue text, a line over
 * {@value #MAX_LINE_CHARS} characters, more than {@code maxCues} cues, a cue over {@code maxCueChars} characters,
 * and a file with no cues at all. Each carries a stable reason code (surfaced as {@code CAPTION_<reason>} on the
 * asset's {@code failureCode}) and the line number, so an author can fix their file.
 *
 * <h2>Why hand-written</h2>
 * No regular expressions: {@code SecurityHygieneArchTest} routes every pattern through {@code BoundedRegex}, and a
 * timestamp grammar is small enough that a scanner is clearer than a pattern anyway. Every loop is linear in the
 * input, and the input is bounded by the ticket's byte ceiling before this runs.
 */
public final class WebVttParser {

    /** Longest line accepted, in chars. A caption line is a sentence; this only stops absurd input early. */
    static final int MAX_LINE_CHARS = 4_096;

    /** Longest cue identifier accepted (identifiers are then dropped). */
    private static final int MAX_IDENTIFIER_CHARS = 256;

    /** Latest timestamp accepted: 99:59:59.999. */
    private static final long MAX_TIMESTAMP_MS = ((99L * 60 + 59) * 60 + 59) * 1000 + 999;

    private static final String ARROW = "-->";

    private static final Map<String, String> NAMED_ENTITIES = Map.of(
            "amp", "&", "lt", "<", "gt", ">", "nbsp", "\u00a0", "lrm", "\u200e", "rlm", "\u200f",
            "quot", "\"", "apos", "'");

    private WebVttParser() {
    }

    /** One cue, text already plain (unescaped). */
    public record Cue(long startMs, long endMs, String text) {
    }

    /** A parsed, sanitised track. */
    public record Track(List<Cue> cues) {

        public Track {
            cues = List.copyOf(cues);
        }

        /** The last cue's end. */
        public long durationMs() {
            long end = 0;
            for (Cue cue : cues) {
                end = Math.max(end, cue.endMs());
            }
            return end;
        }

        /** The canonical file: what is stored and served. */
        public String serialize() {
            StringBuilder out = new StringBuilder("WEBVTT\n");
            for (Cue cue : cues) {
                out.append('\n').append(timestamp(cue.startMs())).append(" --> ").append(timestamp(cue.endMs()))
                        .append('\n');
                // Line by line without String.split, which compiles a regex (SecurityHygieneArchTest).
                String body = cue.text();
                int from = 0;
                while (from <= body.length()) {
                    int newline = body.indexOf('\n', from);
                    int to = newline < 0 ? body.length() : newline;
                    out.append(escape(body.substring(from, to))).append('\n');
                    if (newline < 0) {
                        break;
                    }
                    from = newline + 1;
                }
            }
            return out.toString();
        }
    }

    /** A file refused, with a stable reason code and the 1-based line it was found on (0 for the whole file). */
    public static final class InvalidCaptionException extends RuntimeException {
        private final String reason;
        private final int line;

        InvalidCaptionException(String reason, int line, String detail) {
            super(line > 0 ? "line %d: %s".formatted(line, detail) : detail);
            this.reason = reason;
            this.line = line;
        }

        public String reason() {
            return reason;
        }

        public int line() {
            return line;
        }
    }

    // ------------------------------------------------------------------ parsing

    public static Track parse(byte[] bytes, int maxCues, int maxCueChars) {
        if (bytes == null || bytes.length == 0) {
            throw new InvalidCaptionException("EMPTY", 0, "The caption file is empty.");
        }
        String text = decodeUtf8(bytes);
        if (!text.isEmpty() && text.charAt(0) == '\ufeff') {
            text = text.substring(1);
        }
        if (text.indexOf('\u0000') >= 0) {
            throw new InvalidCaptionException("NUL", 0, "The caption file contains a NUL character.");
        }
        List<String> lines = lines(text);

        // The signature: exactly WEBVTT, optionally followed by a space or tab and free text.
        String first = lines.isEmpty() ? "" : lines.getFirst();
        if (!first.startsWith("WEBVTT")
                || (first.length() > 6 && first.charAt(6) != ' ' && first.charAt(6) != '\t')) {
            throw new InvalidCaptionException("MISSING_HEADER", 1, "A WebVTT file must start with WEBVTT.");
        }

        // Header lines run to the first blank line and are dropped. A timing line there means the blank line that
        // separates the header from the first cue is missing — refused rather than guessed at.
        int index = 1;
        while (index < lines.size() && !lines.get(index).isEmpty()) {
            if (lines.get(index).contains(ARROW)) {
                throw new InvalidCaptionException("HEADER_NOT_TERMINATED", index + 1,
                        "The header must be followed by a blank line before the first cue.");
            }
            index++;
        }

        List<Cue> cues = new ArrayList<>();
        long previousStart = -1;
        while (index < lines.size()) {
            if (lines.get(index).isEmpty()) {
                index++;
                continue;
            }
            int blockStart = index;
            List<String> block = new ArrayList<>();
            while (index < lines.size() && !lines.get(index).isEmpty()) {
                block.add(lines.get(index));
                index++;
            }

            String head = block.getFirst();
            if (isKeyword(head, "NOTE")) {
                for (int i = 0; i < block.size(); i++) {
                    if (block.get(i).contains(ARROW)) {
                        throw new InvalidCaptionException("ARROW_IN_NOTE", blockStart + i + 1,
                                "A NOTE block cannot contain -->.");
                    }
                }
                continue;
            }
            if ((isKeyword(head, "STYLE") || isKeyword(head, "REGION")) && !head.contains(ARROW)) {
                // Presentation. Dropped with everything else presentational; see the class comment.
                for (int i = 1; i < block.size(); i++) {
                    if (block.get(i).contains(ARROW)) {
                        throw new InvalidCaptionException("BAD_BLOCK", blockStart + i + 1,
                                "A STYLE or REGION block cannot contain -->.");
                    }
                }
                continue;
            }

            int timingIndex = 0;
            if (!head.contains(ARROW)) {
                if (head.length() > MAX_IDENTIFIER_CHARS) {
                    throw new InvalidCaptionException("IDENTIFIER_TOO_LONG", blockStart + 1,
                            "A cue identifier can be up to %d characters.".formatted(MAX_IDENTIFIER_CHARS));
                }
                timingIndex = 1;
                if (block.size() < 2 || !block.get(1).contains(ARROW)) {
                    throw new InvalidCaptionException("BAD_BLOCK", blockStart + 1,
                            "Expected a cue timing line (start --> end).");
                }
            }
            int timingLine = blockStart + timingIndex + 1;
            long[] timing = timing(block.get(timingIndex), timingLine);
            if (timing[1] <= timing[0]) {
                throw new InvalidCaptionException("END_BEFORE_START", timingLine,
                        "A cue must end after it starts.");
            }
            if (timing[0] < previousStart) {
                throw new InvalidCaptionException("OUT_OF_ORDER", timingLine,
                        "Cues must be in order of their start times.");
            }
            previousStart = timing[0];

            List<String> payload = new ArrayList<>();
            for (int i = timingIndex + 1; i < block.size(); i++) {
                String raw = block.get(i);
                if (raw.contains(ARROW)) {
                    throw new InvalidCaptionException("ARROW_IN_TEXT", blockStart + i + 1,
                            "Cue text cannot contain -->. Is a blank line missing between two cues?");
                }
                String clean = sanitiseLine(raw).strip();
                if (!clean.isEmpty()) {
                    payload.add(clean);
                }
            }
            if (payload.isEmpty()) {
                // A cue that was only markup, or had no text at all: nothing to show, so nothing to keep.
                continue;
            }
            String cueText = String.join("\n", payload);
            if (cueText.codePointCount(0, cueText.length()) > maxCueChars) {
                throw new InvalidCaptionException("CUE_TOO_LONG", timingLine,
                        "A cue can be up to %d characters.".formatted(maxCueChars));
            }
            if (cues.size() >= maxCues) {
                throw new InvalidCaptionException("TOO_MANY_CUES", timingLine,
                        "A caption file can have up to %d cues.".formatted(maxCues));
            }
            cues.add(new Cue(timing[0], timing[1], cueText));
        }

        if (cues.isEmpty()) {
            throw new InvalidCaptionException("NO_CUES", 0, "The caption file has no cues with text.");
        }
        return new Track(cues);
    }

    private static String decodeUtf8(byte[] bytes) {
        try {
            return StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString();
        } catch (CharacterCodingException e) {
            throw new InvalidCaptionException("NOT_UTF8", 0, "WebVTT files must be UTF-8.");
        }
    }

    /** Splits on CRLF, CR or LF, as WebVTT does. Refuses over-long lines as it goes. */
    private static List<String> lines(String text) {
        List<String> lines = new ArrayList<>();
        int start = 0;
        int i = 0;
        while (i < text.length()) {
            char c = text.charAt(i);
            if (c == '\r' || c == '\n') {
                addLine(lines, text, start, i);
                if (c == '\r' && i + 1 < text.length() && text.charAt(i + 1) == '\n') {
                    i++;
                }
                i++;
                start = i;
            } else {
                i++;
            }
        }
        if (start < text.length()) {
            addLine(lines, text, start, text.length());
        }
        return lines;
    }

    private static void addLine(List<String> lines, String text, int from, int to) {
        if (to - from > MAX_LINE_CHARS) {
            throw new InvalidCaptionException("LINE_TOO_LONG", lines.size() + 1,
                    "Lines can be up to %d characters.".formatted(MAX_LINE_CHARS));
        }
        lines.add(text.substring(from, to));
    }

    /** {@code word} alone on the line, or followed by a space or tab. */
    private static boolean isKeyword(String line, String word) {
        return line.startsWith(word)
                && (line.length() == word.length() || line.charAt(word.length()) == ' '
                || line.charAt(word.length()) == '\t');
    }

    /** {@code start --> end [settings]}; settings are validated only as far as being separated, then dropped. */
    private static long[] timing(String line, int lineNumber) {
        Cursor cursor = new Cursor(line, lineNumber);
        cursor.skipWhitespace();
        long start = cursor.timestamp();
        cursor.skipWhitespace();
        if (!cursor.consume(ARROW)) {
            throw cursor.fail("Expected --> between the start and end times.");
        }
        cursor.skipWhitespace();
        long end = cursor.timestamp();
        if (!cursor.atEnd() && !cursor.atWhitespace()) {
            throw cursor.fail("Expected whitespace after the end time.");
        }
        return new long[]{start, end};
    }

    /** A scanner over one timing line. */
    private static final class Cursor {
        private final String line;
        private final int lineNumber;
        private int position;

        Cursor(String line, int lineNumber) {
            this.line = line;
            this.lineNumber = lineNumber;
        }

        boolean atEnd() {
            return position >= line.length();
        }

        boolean atWhitespace() {
            return !atEnd() && (line.charAt(position) == ' ' || line.charAt(position) == '\t');
        }

        void skipWhitespace() {
            while (atWhitespace()) {
                position++;
            }
        }

        boolean consume(String literal) {
            if (line.startsWith(literal, position)) {
                position += literal.length();
                return true;
            }
            return false;
        }

        InvalidCaptionException fail(String detail) {
            return new InvalidCaptionException("BAD_TIMING", lineNumber, detail);
        }

        /** Digits at the cursor, as {@code {value, count}}. At most 9 digits are read. */
        private long[] digits() {
            int from = position;
            long value = 0;
            while (!atEnd() && line.charAt(position) >= '0' && line.charAt(position) <= '9') {
                if (position - from >= 9) {
                    throw fail("Too many digits in a timestamp.");
                }
                value = value * 10 + (line.charAt(position) - '0');
                position++;
            }
            return new long[]{value, position - from};
        }

        /** {@code [hh:]mm:ss.ttt}, following the WebVTT timestamp algorithm, strictly. */
        long timestamp() {
            long[] first = digits();
            if (first[1] == 0) {
                throw fail("Expected a timestamp.");
            }
            boolean hoursForm = first[1] != 2 || first[0] > 59;
            if (!consume(":")) {
                throw fail("Expected ':' in a timestamp.");
            }
            long[] second = digits();
            if (second[1] != 2) {
                throw fail("Minutes and seconds are two digits.");
            }
            long hours;
            long minutes;
            long seconds;
            if (hoursForm || (!atEnd() && line.charAt(position) == ':')) {
                if (!consume(":")) {
                    throw fail("Expected ':' in a timestamp.");
                }
                long[] third = digits();
                if (third[1] != 2) {
                    throw fail("Seconds are two digits.");
                }
                if (first[1] < 2) {
                    // The syntax requires at least two digits of hours; the lenient parsing algorithm does not.
                    throw fail("Hours are at least two digits.");
                }
                hours = first[0];
                minutes = second[0];
                seconds = third[0];
            } else {
                hours = 0;
                minutes = first[0];
                seconds = second[0];
            }
            if (!consume(".")) {
                throw fail("Expected '.' before the milliseconds.");
            }
            long[] millis = digits();
            if (millis[1] != 3) {
                throw fail("Milliseconds are three digits.");
            }
            if (minutes > 59 || seconds > 59) {
                throw fail("Minutes and seconds must be below 60.");
            }
            long value = ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis[0];
            if (value > MAX_TIMESTAMP_MS) {
                throw fail("Timestamps can be up to 99:59:59.999.");
            }
            return value;
        }
    }

    // ------------------------------------------------------------------ sanitising

    /**
     * One line of cue text reduced to plain characters: tags removed, character references decoded, control and
     * bidi-override characters removed. The result is unescaped; {@link Track#serialize} escapes it again.
     */
    static String sanitiseLine(String raw) {
        StringBuilder out = new StringBuilder(raw.length());
        int i = 0;
        while (i < raw.length()) {
            char c = raw.charAt(i);
            if (c == '<') {
                // A tag, including inline timestamps. An unterminated one runs to the end of the line, which is
                // what the WebVTT tokenizer does with it too.
                int close = raw.indexOf('>', i + 1);
                if (close < 0) {
                    break;
                }
                i = close + 1;
                continue;
            }
            if (c == '&') {
                // Bounded look-ahead, so a line of ampersands stays linear.
                int semicolon = -1;
                for (int k = i + 1; k < raw.length() && k - i <= 12; k++) {
                    if (raw.charAt(k) == ';') {
                        semicolon = k;
                        break;
                    }
                }
                if (semicolon > i + 1) {
                    String decoded = decodeReference(raw.substring(i + 1, semicolon));
                    if (decoded != null) {
                        appendClean(out, decoded);
                        i = semicolon + 1;
                        continue;
                    }
                }
                out.append('&');
                i++;
                continue;
            }
            int codePoint = raw.codePointAt(i);
            appendClean(out, new String(Character.toChars(codePoint)));
            i += Character.charCount(codePoint);
        }
        return out.toString();
    }

    private static String decodeReference(String name) {
        String named = NAMED_ENTITIES.get(name);
        if (named != null) {
            return named;
        }
        if (name.length() < 2 || name.charAt(0) != '#') {
            return null;
        }
        boolean hex = name.charAt(1) == 'x' || name.charAt(1) == 'X';
        String number = name.substring(hex ? 2 : 1);
        if (number.isEmpty() || number.length() > 7) {
            return null;
        }
        int value = 0;
        for (int k = 0; k < number.length(); k++) {
            int digit = Character.digit(number.charAt(k), hex ? 16 : 10);
            if (digit < 0) {
                return null;
            }
            value = value * (hex ? 16 : 10) + digit;
        }
        if (value <= 0 || value > Character.MAX_CODE_POINT
                || (value >= Character.MIN_SURROGATE && value <= Character.MAX_SURROGATE)) {
            return null;
        }
        return new String(Character.toChars(value));
    }

    /** Appends text with control, bidi-override and separator characters removed or normalised. */
    private static void appendClean(StringBuilder out, String text) {
        text.codePoints().forEach(cp -> {
            if (cp == '\t' || cp == 0x2028 || cp == 0x2029) {
                out.append(' ');
            } else if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)
                    || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp == 0xfeff) {
                // Dropped. Bidi embeddings, overrides and isolates are how text is made to read differently from
                // what it contains; plain LRM/RLM marks, which only nudge direction, are kept.
                return;
            } else {
                out.appendCodePoint(cp);
            }
        });
    }

    private static String escape(String text) {
        StringBuilder out = new StringBuilder(text.length() + 8);
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '&' -> out.append("&amp;");
                case '<' -> out.append("&lt;");
                case '>' -> out.append("&gt;");
                default -> out.append(c);
            }
        }
        return out.toString();
    }

    static String timestamp(long ms) {
        long hours = ms / 3_600_000;
        long minutes = (ms / 60_000) % 60;
        long seconds = (ms / 1000) % 60;
        long millis = ms % 1000;
        return String.format(Locale.ROOT, "%02d:%02d:%02d.%03d", hours, minutes, seconds, millis);
    }

    /**
     * The stored track with an HLS {@code X-TIMESTAMP-MAP} header, for players that sync WebVTT to MPEG-TS. Players
     * reading the file on its own ignore the header.
     */
    public static String withTimestampMap(String stored, long mpegtsOffset) {
        if (mpegtsOffset <= 0 || !stored.startsWith("WEBVTT\n")) {
            return stored;
        }
        return "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:" + mpegtsOffset + ",LOCAL:00:00:00.000\n"
                + stored.substring("WEBVTT\n".length());
    }
}
