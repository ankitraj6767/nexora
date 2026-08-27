package com.nexora.platform.text;

/**
 * A span of interest inside a body of user text.
 *
 * <p>Entities are stored as <b>offsets over plain text</b>, never as markup. That single decision
 * removes stored XSS as a category: the server never stores HTML, the API never returns HTML, and the
 * client walks the entity list to build React elements or Flutter {@code TextSpan}s. There is nothing
 * to escape because there is nothing marked up ({@code THREAT_MODEL.md} §7.11).
 *
 * <p>Offsets are in <b>Unicode code points</b>, not UTF-16 units and not bytes. Nexora's first market
 * routinely mixes Devanagari, Latin and emoji in one sentence, and a UTF-16 offset silently splits a
 * surrogate pair — which renders as a broken glyph on some clients and crashes naive substring logic on
 * others.
 *
 * @param kind        what was found
 * @param startOffset inclusive, in code points
 * @param endOffset   exclusive, in code points
 * @param text        the matched text, exactly as the user typed it
 * @param value       the normalised value: a handle without {@code @}, a hashtag without {@code #}, a
 *                    URL with its scheme resolved
 */
public record ContentEntity(Kind kind, int startOffset, int endOffset, String text, String value) {

    public enum Kind {
        MENTION,
        HASHTAG,
        LINK,
        /** {@code $TICKER}. Recognised so it can be rendered consistently; not yet linked anywhere. */
        CASHTAG
    }

    public int length() {
        return endOffset - startOffset;
    }

    public boolean overlaps(ContentEntity other) {
        return startOffset < other.endOffset && other.startOffset < endOffset;
    }

    public static ContentEntity mention(int start, int end, String matched, String handle) {
        return new ContentEntity(Kind.MENTION, start, end, matched, handle.toLowerCase(java.util.Locale.ROOT));
    }

    public static ContentEntity hashtag(int start, int end, String matched, String tag) {
        return new ContentEntity(Kind.HASHTAG, start, end, matched, tag.toLowerCase(java.util.Locale.ROOT));
    }

    public static ContentEntity link(int start, int end, String matched, String url) {
        return new ContentEntity(Kind.LINK, start, end, matched, url);
    }

    public static ContentEntity cashtag(int start, int end, String matched, String ticker) {
        return new ContentEntity(Kind.CASHTAG, start, end, matched, ticker.toUpperCase(java.util.Locale.ROOT));
    }
}
