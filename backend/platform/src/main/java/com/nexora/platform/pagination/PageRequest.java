package com.nexora.platform.pagination;

import com.nexora.platform.config.NexoraProperties;

/**
 * A validated, bounded page request.
 *
 * <p>Exists so that no controller has to remember to clamp {@code limit}. An unbounded page size is a
 * denial-of-service primitive and a scraping accelerant: {@code ?limit=100000} turns one request into
 * a table scan.
 *
 * <p>{@code fetchLimit()} is {@code limit + 1} — the standard keyset trick. Fetching one extra row
 * tells us whether a further page exists without a second {@code COUNT} query, and the extra row is
 * dropped before the response is built.
 *
 * @param limit  requested page size, already clamped
 * @param cursor raw cursor from the client, still to be decoded and verified
 */
public record PageRequest(int limit, String cursor) {

    /** Clamps to {@code [1, max]}, defaulting a null or non-positive value. */
    public static PageRequest of(Integer requestedLimit, String cursor, NexoraProperties.Limits limits) {
        int resolved = requestedLimit == null || requestedLimit <= 0
                ? limits.pageSizeDefault()
                : Math.min(requestedLimit, limits.pageSizeMax());
        return new PageRequest(resolved, cursor);
    }

    /** For tests and internal callers that already know their bounds. */
    public static PageRequest of(int limit) {
        return new PageRequest(Math.max(1, Math.min(limit, 50)), null);
    }

    /** Rows to fetch: one more than requested, to detect whether another page exists. */
    public int fetchLimit() {
        return limit + 1;
    }

    public boolean isFirstPage() {
        return cursor == null || cursor.isBlank();
    }
}
