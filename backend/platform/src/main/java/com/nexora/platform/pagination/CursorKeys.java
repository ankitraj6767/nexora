package com.nexora.platform.pagination;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;

import java.time.Instant;
import java.time.format.DateTimeParseException;

/**
 * Composite sort keys for {@link Cursor#sortKey()}.
 *
 * <h2>Why not {@link Cursor#ofInstant}</h2>
 * {@code ofInstant} stores epoch <em>milliseconds</em>, and PostgreSQL stores timestamps to the
 * <em>microsecond</em>. A keyset predicate {@code created_at < :cursor} built from a truncated value skips every
 * row that shares the cursor row's millisecond but sorts after it — invisible in a test with one row per second
 * and a steady trickle of missing items in production. These keys carry the full {@link Instant}.
 *
 * <h2>Why a separator other than {@code |}</h2>
 * {@code |} is the field separator of the signed payload itself; a sort key containing one would make
 * {@link SignedCursor#decode} reject a cursor it had just issued. {@code ~} appears in no ISO-8601 instant, no
 * decimal and no UUID.
 */
public final class CursorKeys {

    private static final String SEPARATOR = "~";

    private CursorKeys() {
    }

    /** Joins parts into one sort key. Parts must not contain {@code ~} or {@code |}. */
    public static String join(Object... parts) {
        StringBuilder key = new StringBuilder();
        for (int index = 0; index < parts.length; index++) {
            String part = String.valueOf(parts[index]);
            if (part.contains(SEPARATOR) || part.contains("|")) {
                throw new IllegalArgumentException("A cursor key part may not contain '~' or '|'");
            }
            if (index > 0) {
                key.append(SEPARATOR);
            }
            key.append(part);
        }
        return key.toString();
    }

    /**
     * Splits a sort key back into exactly {@code expected} parts.
     *
     * @throws NexoraException {@code INVALID_CURSOR} when the shape differs. Unreachable for a cursor this
     *         server signed with the same endpoint binding, but a mismatch is a client bug to reject, not a 500
     */
    public static String[] split(String sortKey, int expected) {
        String[] parts = sortKey == null ? new String[0] : sortKey.split(SEPARATOR, -1);
        if (parts.length != expected) {
            throw new NexoraException(ErrorCode.INVALID_CURSOR);
        }
        return parts;
    }

    /** Full-precision instant, the inverse of {@link Instant#toString()}. */
    public static Instant instant(String part) {
        try {
            return Instant.parse(part);
        } catch (DateTimeParseException | NullPointerException e) {
            throw new NexoraException(ErrorCode.INVALID_CURSOR);
        }
    }

    public static long number(String part) {
        try {
            return Long.parseLong(part);
        } catch (NumberFormatException e) {
            throw new NexoraException(ErrorCode.INVALID_CURSOR);
        }
    }

    public static double decimal(String part) {
        try {
            double value = Double.parseDouble(part);
            if (Double.isNaN(value) || Double.isInfinite(value)) {
                throw new NexoraException(ErrorCode.INVALID_CURSOR);
            }
            return value;
        } catch (NumberFormatException e) {
            throw new NexoraException(ErrorCode.INVALID_CURSOR);
        }
    }
}
