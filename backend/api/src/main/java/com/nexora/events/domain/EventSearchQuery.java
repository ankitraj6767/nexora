package com.nexora.events.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;

import java.util.Locale;

/**
 * A validated event search: the cleaned text, its partial-word pattern, and the {@code upcoming} flag.
 *
 * <p>Pure and separate from {@link EventService} so the rules that decide what reaches SQL — trimming, the
 * length bounds, LIKE escaping, what the cursor is bound to — are unit-testable without a database.
 *
 * @param text     trimmed and whitespace-collapsed, case preserved for {@code websearch_to_tsquery} (which
 *                 folds case itself)
 * @param contains a {@code LIKE} pattern for {@code lower(title)}: lower-cased, wildcards escaped, wrapped in
 *                 {@code %}
 * @param upcoming true to keep only scheduled events that have not ended
 */
public record EventSearchQuery(String text, String contains, boolean upcoming) {

    /** Below this a query matches most of the table and means nothing — the communities search rule. */
    static final int MIN_LENGTH = 2;

    /** Same ceiling as universal search. */
    static final int MAX_LENGTH = 200;

    /** Cursor endpoint id. */
    static final String ENDPOINT = "events.search";

    /**
     * @return the parsed query, or null when the text is shorter than {@link #MIN_LENGTH} — the caller answers
     *         that with an empty page, as {@code /communities/search} does, rather than an error: a search box
     *         that has had one character typed into it is not a mistake
     * @throws NexoraException {@code VALIDATION_FAILED} for a query over {@link #MAX_LENGTH} code points
     */
    public static EventSearchQuery parse(String raw, Boolean upcoming) {
        String cleaned = raw == null ? "" : raw.strip().replaceAll("\\s+", " ");
        int length = cleaned.codePointCount(0, cleaned.length());
        if (length > MAX_LENGTH) {
            throw NexoraException.validation("q", "TOO_LONG", "That search is too long.");
        }
        if (length < MIN_LENGTH) {
            return null;
        }
        String escaped = cleaned.toLowerCase(Locale.ROOT)
                .replace("\\", "\\\\")
                .replace("%", "\\%")
                .replace("_", "\\_");
        return new EventSearchQuery(cleaned, "%" + escaped + "%", upcoming == null || upcoming);
    }

    /**
     * The cursor binding. Lower-cased text, because the query is case-insensitive end to end and a client that
     * re-sends "Meetup" as "meetup" is asking for the same results.
     */
    public String filterHash() {
        return SignedCursor.filterHash(ENDPOINT, text.toLowerCase(Locale.ROOT), upcoming);
    }
}
