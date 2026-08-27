package com.nexora.platform.pagination;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.util.List;
import java.util.function.Function;

/**
 * The collection response shape for every list endpoint.
 *
 * <pre>{ "items": [...], "nextCursor": "..." | null, "totalCount": null }</pre>
 *
 * <h2>Why {@code totalCount} is usually null</h2>
 * An exact count on a social surface is expensive (a full index scan on a large table), leaks volume
 * information we would rather not publish, and is almost never what a user needs — nobody paging a
 * feed wants to know there are 41 302 items. It is populated only where the product genuinely displays
 * a count and that count is already maintained as a counter (a community's member count, for example).
 *
 * <p>The field exists rather than being omitted so that a client can distinguish "we do not provide a
 * count here" (null) from "the count is zero".
 *
 * @param items      the page, at most {@code limit} entries
 * @param nextCursor opaque cursor for the following page, or {@code null} at the end of the list
 * @param totalCount exact count when cheap and meaningful, otherwise {@code null}
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
public record Page<T>(List<T> items, String nextCursor, Long totalCount) {

    public static <T> Page<T> of(List<T> items, String nextCursor) {
        return new Page<>(List.copyOf(items), nextCursor, null);
    }

    public static <T> Page<T> of(List<T> items, String nextCursor, long totalCount) {
        return new Page<>(List.copyOf(items), nextCursor, totalCount);
    }

    /** The end of a list: items, no cursor. */
    public static <T> Page<T> last(List<T> items) {
        return new Page<>(List.copyOf(items), null, null);
    }

    public static <T> Page<T> empty() {
        return new Page<>(List.of(), null, null);
    }

    /**
     * Maps entities to a response projection while preserving the cursor.
     *
     * <p>Kept on the page rather than done by hand at each call site because forgetting to carry
     * {@code nextCursor} through a mapping step silently truncates pagination at one page — a bug that
     * is easy to write and hard to notice.
     */
    public <R> Page<R> map(Function<? super T, ? extends R> mapper) {
        return new Page<>(items.stream().map(mapper).map(r -> (R) r).toList(), nextCursor, totalCount);
    }

    public boolean hasMore() {
        return nextCursor != null;
    }

    public boolean isEmpty() {
        return items.isEmpty();
    }

    public int size() {
        return items.size();
    }
}
