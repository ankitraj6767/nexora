package com.nexora.platform.text;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Single-pass extractor for mentions, hashtags, links and cashtags.
 *
 * <h2>Why this is hand-written and not a regex</h2>
 * A regex for "an @mention followed by optional whitespace, repeated" is one nested quantifier away
 * from catastrophic backtracking. A 5 000-character post of {@code "a"*5000 + "!"} against a pattern
 * like {@code (\w+\s?)+$} pins a CPU for minutes, and fifty such requests exhaust the pool. That is
 * {@code THREAT_MODEL.md} T-20, and the mitigation named there is this class.
 *
 * <p>The scanner is O(n) in the input length with no backtracking by construction. The fuzz test
 * ({@code ContentEntityExtractorFuzzTest}) asserts p99 under 5 ms on 10 KiB adversarial inputs, which a
 * regex-based implementation cannot promise.
 *
 * <h2>Code points, not chars</h2>
 * Offsets are code-point based throughout. Nexora's first market mixes Devanagari, Latin and emoji
 * freely, and a UTF-16 offset splits surrogate pairs — producing broken glyphs on some clients and
 * exceptions on others.
 */
public final class LinearScanner {

    /** Matches the canonical handle rule from {@code CANONICAL_DECISIONS.md} §1. */
    private static final int HANDLE_MIN = 3;
    private static final int HANDLE_MAX = 24;
    private static final int HASHTAG_MAX = 100;
    private static final int URL_MAX = 2048;
    private static final int CASHTAG_MAX = 8;

    private LinearScanner() {
    }

    /**
     * Extracts every entity in one pass.
     *
     * <p>Entities never overlap: the scanner always advances past what it consumed, so a URL containing
     * a {@code #fragment} does not also yield a hashtag.
     */
    public static List<ContentEntity> scan(String text) {
        if (text == null || text.isEmpty()) {
            return List.of();
        }

        int[] codePoints = text.codePoints().toArray();
        List<ContentEntity> entities = new ArrayList<>();
        int index = 0;

        while (index < codePoints.length) {
            int codePoint = codePoints[index];

            if (codePoint == '@' && isEntityStart(codePoints, index)) {
                index = scanHandleLike(codePoints, index, entities, ContentEntity.Kind.MENTION);
            } else if (codePoint == '#' && isEntityStart(codePoints, index)) {
                index = scanHandleLike(codePoints, index, entities, ContentEntity.Kind.HASHTAG);
            } else if (codePoint == '$' && isEntityStart(codePoints, index)) {
                index = scanHandleLike(codePoints, index, entities, ContentEntity.Kind.CASHTAG);
            } else if (isUrlStart(codePoints, index)) {
                index = scanUrl(codePoints, index, entities);
            } else {
                index++;
            }
        }

        return List.copyOf(entities);
    }

    public static List<ContentEntity> scan(String text, ContentEntity.Kind... kinds) {
        List<ContentEntity.Kind> wanted = List.of(kinds);
        return scan(text).stream().filter(entity -> wanted.contains(entity.kind())).toList();
    }

    /** Convenience for the common case of resolving mentioned handles. */
    public static List<String> mentionedHandles(String text) {
        return scan(text).stream()
                .filter(entity -> entity.kind() == ContentEntity.Kind.MENTION)
                .map(ContentEntity::value)
                .distinct()
                .toList();
    }

    public static List<String> hashtags(String text) {
        return scan(text).stream()
                .filter(entity -> entity.kind() == ContentEntity.Kind.HASHTAG)
                .map(ContentEntity::value)
                .distinct()
                .toList();
    }

    /** Code-point length, so a caller can enforce a limit users actually perceive as characters. */
    public static int codePointLength(String text) {
        return text == null ? 0 : (int) text.codePoints().count();
    }

    // ------------------------------------------------------------------ internals

    /**
     * A sigil only starts an entity at the beginning of the text or after a boundary character.
     *
     * <p>Without this, {@code someone@example.com} would yield a mention of {@code example} and
     * {@code C#} would yield a hashtag — both wrong, and the mention case would generate an unwanted
     * notification to a real account.
     */
    private static boolean isEntityStart(int[] codePoints, int index) {
        if (index == 0) {
            return true;
        }
        int previous = codePoints[index - 1];
        return Character.isWhitespace(previous)
                || previous == '(' || previous == '[' || previous == '{'
                || previous == '"' || previous == '\'' || previous == ','
                || previous == ':' || previous == ';' || previous == '\n';
    }

    private static int scanHandleLike(int[] codePoints,
                                      int sigilIndex,
                                      List<ContentEntity> entities,
                                      ContentEntity.Kind kind) {
        int cursor = sigilIndex + 1;
        StringBuilder value = new StringBuilder();
        int max = switch (kind) {
            case MENTION -> HANDLE_MAX;
            case HASHTAG -> HASHTAG_MAX;
            case CASHTAG -> CASHTAG_MAX;
            default -> HANDLE_MAX;
        };

        boolean hashtagMarkAttached = false;
        while (cursor < codePoints.length && value.length() < max) {
            int codePoint = codePoints[cursor];
            boolean acceptable = switch (kind) {
                // Handles are ASCII-only by canonical rule. That is a deliberate anti-impersonation
                // measure: Unicode handles invite confusable-script attacks (THREAT_MODEL.md T-30).
                case MENTION -> isAsciiHandleChar(codePoint);
                // Hashtags accept letters and digits in any script, and non-spacing/spacing
                // combining marks attached to a letter. Ordinary Hindi and Tamil words need them.
                case HASHTAG -> Character.isLetterOrDigit(codePoint) || codePoint == '_'
                        || (hashtagMarkAttached && isHashtagLetterMark(codePoint));
                case CASHTAG -> codePoint >= 'A' && codePoint <= 'Z';
                default -> false;
            };
            if (!acceptable) {
                break;
            }
            value.appendCodePoint(codePoint);
            if (kind == ContentEntity.Kind.HASHTAG) {
                // A digit or underscore ends the attached letter cluster. A mark cannot
                // start a tag or attach to a punctuation/digit separator.
                hashtagMarkAttached = Character.isLetter(codePoint)
                        || (hashtagMarkAttached && isHashtagLetterMark(codePoint));
            }
            cursor++;
        }

        String raw = value.toString();
        if (!isValidValue(kind, raw)) {
            // Not a valid entity. Advance one past the sigil so the scanner cannot loop, and so a
            // stray '@' in prose is simply skipped rather than reconsidered.
            return sigilIndex + 1;
        }

        String matched = new String(codePoints, sigilIndex, cursor - sigilIndex)
                .replace("\u0000", "");

        entities.add(switch (kind) {
            case MENTION -> ContentEntity.mention(sigilIndex, cursor, matched, raw);
            case HASHTAG -> ContentEntity.hashtag(sigilIndex, cursor, matched, raw);
            case CASHTAG -> ContentEntity.cashtag(sigilIndex, cursor, matched, raw);
            default -> throw new IllegalStateException("Unexpected kind " + kind);
        });

        return cursor;
    }

    private static boolean isValidValue(ContentEntity.Kind kind, String value) {
        return switch (kind) {
            case MENTION -> value.length() >= HANDLE_MIN
                    && value.length() <= HANDLE_MAX
                    && Character.isLetterOrDigit(value.charAt(0))
                    && Character.isLetterOrDigit(value.charAt(value.length() - 1))
                    && !value.contains("..");
            // A hashtag must contain at least one letter, so "#1" and "#2026" are not hashtags. Purely
            // numeric tags are almost always dates or scores rather than topics, and indexing them
            // produces noise nobody browses.
            case HASHTAG -> !value.isEmpty()
                    && value.length() <= HASHTAG_MAX
                    && value.codePoints().anyMatch(Character::isLetter);
            case CASHTAG -> value.length() >= 1 && value.length() <= CASHTAG_MAX;
            default -> false;
        };
    }

    private static boolean isHashtagLetterMark(int codePoint) {
        int type = Character.getType(codePoint);
        return type == Character.NON_SPACING_MARK || type == Character.COMBINING_SPACING_MARK;
    }

    private static boolean isAsciiHandleChar(int codePoint) {
        return (codePoint >= 'a' && codePoint <= 'z')
                || (codePoint >= 'A' && codePoint <= 'Z')
                || (codePoint >= '0' && codePoint <= '9')
                || codePoint == '_' || codePoint == '.';
    }

    /**
     * Detects the start of an {@code http://} or {@code https://} URL.
     *
     * <p>Only those two schemes. A {@code javascript:} or {@code data:} URL is never recognised as a
     * link entity, so it can never be rendered as one — the scheme allow-list lives here rather than
     * only in the client, because relying on the client would make every client a security boundary.
     */
    private static boolean isUrlStart(int[] codePoints, int index) {
        if (!isEntityStart(codePoints, index)) {
            return false;
        }
        return matchesAt(codePoints, index, "https://") || matchesAt(codePoints, index, "http://");
    }

    private static int scanUrl(int[] codePoints, int start, List<ContentEntity> entities) {
        int cursor = start;
        StringBuilder url = new StringBuilder();

        while (cursor < codePoints.length && url.length() < URL_MAX) {
            int codePoint = codePoints[cursor];
            if (Character.isWhitespace(codePoint) || codePoint == '<' || codePoint == '>'
                    || codePoint == '"' || codePoint == '\u0000') {
                break;
            }
            url.appendCodePoint(codePoint);
            cursor++;
        }

        // Trailing punctuation almost always belongs to the sentence, not the URL:
        // "see https://example.com." should not link the full stop.
        while (url.length() > 0 && isTrailingPunctuation(url.charAt(url.length() - 1))) {
            url.deleteCharAt(url.length() - 1);
            cursor--;
        }

        String candidate = url.toString();
        if (candidate.length() <= "https://".length() || !hasHost(candidate)) {
            return start + 1;
        }

        entities.add(ContentEntity.link(start, cursor, candidate, candidate));
        return cursor;
    }

    private static boolean isTrailingPunctuation(char ch) {
        return ch == '.' || ch == ',' || ch == ';' || ch == ':' || ch == '!' || ch == '?'
                || ch == ')' || ch == ']' || ch == '}' || ch == '\'' || ch == '"';
    }

    private static boolean hasHost(String url) {
        int schemeEnd = url.indexOf("://");
        if (schemeEnd < 0) {
            return false;
        }
        String remainder = url.substring(schemeEnd + 3);
        int hostEnd = remainder.length();
        for (int i = 0; i < remainder.length(); i++) {
            char ch = remainder.charAt(i);
            if (ch == '/' || ch == '?' || ch == '#') {
                hostEnd = i;
                break;
            }
        }
        String host = remainder.substring(0, hostEnd);
        // Require a dot so "http://localhost" in prose is not linked, and reject an empty host.
        return host.length() >= 3 && host.contains(".") && !host.startsWith(".") && !host.endsWith(".");
    }

    private static boolean matchesAt(int[] codePoints, int index, String literal) {
        String lower = literal.toLowerCase(Locale.ROOT);
        if (index + lower.length() > codePoints.length) {
            return false;
        }
        for (int i = 0; i < lower.length(); i++) {
            if (Character.toLowerCase(codePoints[index + i]) != lower.charAt(i)) {
                return false;
            }
        }
        return true;
    }
}
