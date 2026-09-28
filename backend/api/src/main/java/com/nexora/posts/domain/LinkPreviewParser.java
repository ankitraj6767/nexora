package com.nexora.posts.domain;

import java.net.URI;
import java.util.HashMap;
import java.util.Map;

/**
 * Extracts the handful of fields a preview shows from a fetched page — tolerantly, and in bounded time.
 *
 * <h2>Why not a regular expression, and why not an HTML library</h2>
 * The input is written by whoever controls the linked site, which for a hostile link is the attacker. A backtracking
 * regex over it is a ReDoS primitive, and {@code SecurityHygieneArchTest} only lets {@code BoundedRegex} compile a
 * pattern at all — whose input ceiling (64K) is below a normal page. A full HTML parser (jsoup) is not a dependency
 * of this build, and adding one to read five attributes is a large new parser to keep patched for a small need.
 *
 * <p>So this is a single forward scan with no backtracking: every loop advances the cursor, so the cost is linear in
 * the characters examined, and at most {@link #MAX_SCAN} are examined. It understands exactly as much HTML as it
 * needs — tags, quoted and unquoted attributes, comments, and the raw-text elements whose contents must be skipped
 * so a {@code <meta>} written inside a {@code <script>} string is not believed.
 *
 * <h2>What it trusts, which is nothing</h2>
 * <ul>
 *   <li>Stops at {@code </head>} or {@code <body>}. Open Graph tags belong in the head, and a page body is where
 *       user-generated content on the linked site lives — a comment on a forum could otherwise set the title.</li>
 *   <li>Every value is entity-decoded, stripped of controls and bidi overrides, whitespace-collapsed, and truncated to
 *       its column in code points. The result is plain text, rendered as text like a post body: a decoded
 *       {@code <script>} is characters, not markup, and no client may treat it otherwise.</li>
 *   <li>The first occurrence of each key wins, so a page cannot override its real title with a later one.</li>
 *   <li>{@code og:url} and {@code <link rel=canonical>} are ignored. The preview is of the URL the author posted; a
 *       page that could rename itself could make its card claim to be somewhere else.</li>
 * </ul>
 */
final class LinkPreviewParser {

    /** Characters examined. The {@code <head>} of a real page is a few KB; anything this deep is not a head. */
    static final int MAX_SCAN = 256 * 1024;

    /** Column widths of {@code posts_link_preview}, in characters. */
    static final int TITLE_MAX = 300;
    static final int DESCRIPTION_MAX = 600;
    static final int SITE_NAME_MAX = 120;

    /** Bounds on one tag, so a single enormous attribute cannot dominate the scan. */
    private static final int MAX_ATTRIBUTES = 32;
    private static final int MAX_VALUE = 4096;

    private LinkPreviewParser() {
    }

    /**
     * @param title       {@code og:title}, then {@code twitter:title}, then {@code <title>}
     * @param description {@code og:description}, then {@code twitter:description}, then {@code description}
     * @param imageUrl    {@code og:image:secure_url}, {@code og:image}, {@code og:image:url}, {@code twitter:image} —
     *                    resolved against the page and kept only when {@code https}
     * @param siteName    {@code og:site_name}
     */
    record Parsed(String title, String description, String imageUrl, String siteName) {

        static final Parsed EMPTY = new Parsed(null, null, null, null);

        /** Whether there is anything to render. A preview with none of these is a bare link, which the post has. */
        boolean isEmpty() {
            return title == null && description == null && imageUrl == null;
        }
    }

    static Parsed parse(String html, URI page) {
        if (html == null || html.isEmpty()) {
            return Parsed.EMPTY;
        }
        int end = Math.min(html.length(), MAX_SCAN);
        Map<String, String> meta = new HashMap<>();
        String titleTag = null;

        int i = 0;
        while (i < end) {
            int lt = html.indexOf('<', i);
            if (lt < 0 || lt >= end) {
                break;
            }
            if (startsWith(html, lt, "<!--", end)) {
                int close = indexOfIgnoreCase(html, "-->", lt + 4, end);
                if (close < 0) {
                    break;
                }
                i = close + 3;
                continue;
            }
            if (startsWith(html, lt, "</", end)) {
                if (startsWithIgnoreCase(html, lt + 2, "head", end)) {
                    break;
                }
                i = skipPast(html, '>', lt + 2, end);
                continue;
            }
            if (lt + 1 < end && (html.charAt(lt + 1) == '!' || html.charAt(lt + 1) == '?')) {
                i = skipPast(html, '>', lt + 2, end);
                continue;
            }

            int nameStart = lt + 1;
            int nameEnd = nameStart;
            while (nameEnd < end && isNameChar(html.charAt(nameEnd))) {
                nameEnd++;
            }
            if (nameEnd == nameStart) {
                // "<" followed by something that is not a tag name — "a < b" in text. Not a tag.
                i = lt + 1;
                continue;
            }
            String name = html.substring(nameStart, nameEnd).toLowerCase(java.util.Locale.ROOT);
            if ("body".equals(name)) {
                break;
            }

            Map<String, String> attributes = new HashMap<>();
            int tagEnd = readAttributes(html, nameEnd, end, attributes);
            if (tagEnd < 0) {
                break;
            }
            i = tagEnd;

            switch (name) {
                case "meta" -> {
                    String key = attributes.getOrDefault("property", attributes.get("name"));
                    String content = attributes.get("content");
                    if (key != null && content != null) {
                        meta.putIfAbsent(key.strip().toLowerCase(java.util.Locale.ROOT), content);
                    }
                }
                case "title" -> {
                    int close = indexOfIgnoreCase(html, "</title", i, end);
                    int textEnd = close < 0 ? end : close;
                    if (titleTag == null) {
                        titleTag = html.substring(i, Math.min(textEnd, i + MAX_VALUE));
                    }
                    i = close < 0 ? end : close;
                }
                case "script", "style", "noscript", "template", "textarea", "xmp", "iframe" -> {
                    // Raw text: whatever is inside is not markup, however much it looks like some.
                    int close = indexOfIgnoreCase(html, "</" + name, i, end);
                    i = close < 0 ? end : close;
                }
                default -> {
                    // Any other element in the head is irrelevant.
                }
            }
        }

        String title = clean(first(meta, "og:title", "twitter:title"), TITLE_MAX);
        if (title == null) {
            title = clean(titleTag, TITLE_MAX);
        }
        String description = clean(first(meta, "og:description", "twitter:description", "description"),
                DESCRIPTION_MAX);
        String siteName = clean(meta.get("og:site_name"), SITE_NAME_MAX);
        String image = null;
        for (String key : new String[] {"og:image:secure_url", "og:image", "og:image:url", "twitter:image"}) {
            String raw = meta.get(key);
            if (raw != null) {
                image = LinkPreviewUrls.imageUrl(decodeEntities(raw).strip(), page).orElse(null);
                if (image != null) {
                    break;
                }
            }
        }
        return new Parsed(title, description, image, siteName);
    }

    // ------------------------------------------------------------------ tag scanning

    /**
     * Reads attributes up to the tag's {@code >}.
     *
     * @return the index just past {@code >}, or -1 when the tag never closes inside the scan window
     */
    private static int readAttributes(String html, int from, int end, Map<String, String> into) {
        int i = from;
        int seen = 0;
        while (i < end) {
            char c = html.charAt(i);
            if (c == '>') {
                return i + 1;
            }
            if (Character.isWhitespace(c) || c == '/') {
                i++;
                continue;
            }
            int keyStart = i;
            while (i < end && !Character.isWhitespace(html.charAt(i)) && html.charAt(i) != '='
                    && html.charAt(i) != '>' && html.charAt(i) != '/') {
                i++;
            }
            String key = html.substring(keyStart, Math.min(i, keyStart + 64)).toLowerCase(java.util.Locale.ROOT);
            while (i < end && Character.isWhitespace(html.charAt(i))) {
                i++;
            }
            String value = "";
            if (i < end && html.charAt(i) == '=') {
                i++;
                while (i < end && Character.isWhitespace(html.charAt(i))) {
                    i++;
                }
                if (i < end && (html.charAt(i) == '"' || html.charAt(i) == '\'')) {
                    char quote = html.charAt(i);
                    int close = html.indexOf(quote, i + 1);
                    if (close < 0 || close >= end) {
                        // An unterminated quote swallows the rest of the document in a browser too; stop here
                        // rather than guess where the author meant it to end.
                        return -1;
                    }
                    value = html.substring(i + 1, Math.min(close, i + 1 + MAX_VALUE));
                    i = close + 1;
                } else {
                    int valueStart = i;
                    while (i < end && !Character.isWhitespace(html.charAt(i)) && html.charAt(i) != '>') {
                        i++;
                    }
                    value = html.substring(valueStart, Math.min(i, valueStart + MAX_VALUE));
                }
            }
            if (!key.isEmpty() && seen++ < MAX_ATTRIBUTES) {
                into.putIfAbsent(key, value);
            }
        }
        return -1;
    }

    private static int skipPast(String html, char target, int from, int end) {
        int found = html.indexOf(target, from);
        return found < 0 || found >= end ? end : found + 1;
    }

    private static boolean isNameChar(char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == ':';
    }

    private static boolean startsWith(String html, int at, String literal, int end) {
        return at + literal.length() <= end && html.startsWith(literal, at);
    }

    private static boolean startsWithIgnoreCase(String html, int at, String literal, int end) {
        return at + literal.length() <= end && html.regionMatches(true, at, literal, 0, literal.length());
    }

    /**
     * Case-insensitive search without lower-casing the document: {@code toLowerCase} can change a string's length
     * (U+0130 becomes two chars), which would misalign every index taken from the copy. Linear: each candidate is a
     * {@code '<'} or {@code '-'} found by {@code indexOf}, checked once.
     */
    private static int indexOfIgnoreCase(String html, String literal, int from, int end) {
        char first = literal.charAt(0);
        int i = from;
        while (i < end) {
            int found = html.indexOf(first, i);
            if (found < 0 || found + literal.length() > end) {
                return -1;
            }
            if (html.regionMatches(true, found, literal, 0, literal.length())) {
                return found;
            }
            i = found + 1;
        }
        return -1;
    }

    private static String first(Map<String, String> meta, String... keys) {
        for (String key : keys) {
            String value = meta.get(key);
            if (value != null && !value.isBlank()) {
                return value;
            }
        }
        return null;
    }

    // ------------------------------------------------------------------ text

    /**
     * Decodes, strips invisible and reordering characters, collapses whitespace and truncates to {@code max} code
     * points. Null when nothing is left.
     */
    static String clean(String raw, int max) {
        if (raw == null) {
            return null;
        }
        String decoded = decodeEntities(raw);
        StringBuilder out = new StringBuilder(Math.min(decoded.length(), max * 2));
        boolean pendingSpace = false;
        boolean truncated = false;
        int written = 0;
        for (int index = 0; index < decoded.length(); ) {
            int cp = decoded.codePointAt(index);
            index += Character.charCount(cp);
            if (Character.isWhitespace(cp) || Character.isSpaceChar(cp)) {
                pendingSpace = out.length() > 0;
                continue;
            }
            if (isInvisible(cp)) {
                continue;
            }
            // Room for this code point, and for the separating space when one is owed.
            if (written + (pendingSpace ? 2 : 1) > max) {
                truncated = true;
                break;
            }
            if (pendingSpace) {
                out.append(' ');
                written++;
                pendingSpace = false;
            }
            out.appendCodePoint(cp);
            written++;
        }
        if (truncated && out.length() > 0) {
            // Mark the cut rather than end mid-word as though that were the text. The ellipsis replaces the last
            // code point, so the result still fits the column.
            out.setLength(out.offsetByCodePoints(out.length(), -1));
            out.append('…');
        }
        String result = out.toString().strip();
        return result.isEmpty() ? null : result;
    }

    /**
     * Controls, format characters (bidi overrides and isolates, zero-width space, BOM, soft hyphen), lone surrogates,
     * private-use and unassigned code points. The two joiners are kept: emoji sequences and several scripts need them.
     */
    private static boolean isInvisible(int cp) {
        if (cp == 0x200C || cp == 0x200D) {
            return false;
        }
        int type = Character.getType(cp);
        return type == Character.CONTROL || type == Character.FORMAT || type == Character.SURROGATE
                || type == Character.PRIVATE_USE || type == Character.UNASSIGNED;
    }

    /**
     * HTML character references: the handful of named ones a head actually uses, and numeric ones. Anything else is
     * left as written — an unknown {@code &name;} rendered literally is ugly and harmless, and a full entity table
     * is two thousand names to be wrong about. A reference to a control, a surrogate or past U+10FFFF decodes to
     * nothing.
     */
    static String decodeEntities(String raw) {
        if (raw.indexOf('&') < 0) {
            return raw;
        }
        StringBuilder out = new StringBuilder(raw.length());
        int i = 0;
        while (i < raw.length()) {
            char c = raw.charAt(i);
            if (c != '&') {
                out.append(c);
                i++;
                continue;
            }
            int semi = raw.indexOf(';', i + 1);
            if (semi < 0 || semi - i > 12) {
                out.append(c);
                i++;
                continue;
            }
            String ref = raw.substring(i + 1, semi);
            String decoded = decodeReference(ref);
            if (decoded == null) {
                out.append(c);
                i++;
                continue;
            }
            out.append(decoded);
            i = semi + 1;
        }
        return out.toString();
    }

    private static String decodeReference(String ref) {
        switch (ref) {
            case "amp": return "&";
            case "lt": return "<";
            case "gt": return ">";
            case "quot": return "\"";
            case "apos": return "'";
            case "nbsp": return " ";
            case "ndash": return "–";
            case "mdash": return "—";
            case "hellip": return "…";
            case "rsquo": return "’";
            case "lsquo": return "‘";
            case "rdquo": return "”";
            case "ldquo": return "“";
            default: break;
        }
        if (ref.length() < 2 || ref.charAt(0) != '#') {
            return null;
        }
        int codePoint;
        try {
            codePoint = (ref.charAt(1) == 'x' || ref.charAt(1) == 'X')
                    ? Integer.parseInt(ref.substring(2), 16)
                    : Integer.parseInt(ref.substring(1));
        } catch (NumberFormatException e) {
            return null;
        }
        if (codePoint <= 0 || codePoint > Character.MAX_CODE_POINT
                || (codePoint >= Character.MIN_SURROGATE && codePoint <= Character.MAX_SURROGATE)
                || Character.getType(codePoint) == Character.CONTROL) {
            return "";
        }
        return new String(Character.toChars(codePoint));
    }
}
