package com.nexora.socialgraph.infrastructure;

import java.util.UUID;

/**
 * The tiebreak half of the graph lists' {@code (created_at, other_user_id)} keyset.
 *
 * <h2>Why a timestamp-only cursor maps to the lowest id</h2>
 * The graph routes accept {@code before} alone — it was the only cursor the older clients knew — and they meant
 * "strictly older than this". With the row comparison {@code (created_at, id) < (before, beforeId)}, a
 * {@code beforeId} of the all-zero UUID admits no row at exactly {@code before} (PostgreSQL orders {@code uuid}
 * bytewise, and nothing sorts below zero), so the comparison collapses to {@code created_at < before} and the old
 * meaning is kept exactly. Using the highest id instead would re-serve every row at that instant, including the one
 * the client just rendered.
 *
 * <p>A client that also sends {@code beforeId} gets the full tiebreak and never skips an edge that shares a
 * timestamp with the page boundary — which a bulk import or a follow-back burst does produce.
 */
public final class GraphKeyset {

    /** Sorts below every real id in PostgreSQL's {@code uuid} ordering. */
    public static final UUID LOWEST_ID = new UUID(0L, 0L);

    private GraphKeyset() {
    }

    public static UUID idOrLowest(UUID beforeId) {
        return beforeId == null ? LOWEST_ID : beforeId;
    }
}
