package com.nexora.platform.pagination;

import java.time.Instant;
import java.util.UUID;

/**
 * A decoded pagination cursor.
 *
 * <p>Keyset pagination over {@code (sortKey, id)}. There is no page number and no offset anywhere in
 * the API: a deep offset degrades with scale, cannot survive table partitioning, and lets a scraper
 * jump straight to record one million ({@code adr/0006}).
 *
 * <p>The cursor is opaque and signed on the wire. The fields below are what the signature covers, and
 * three of them exist purely to make a cursor non-transferable:
 *
 * <ul>
 *   <li>{@code principalId} — a cursor issued to one account is rejected for another. This is what
 *       stops a scraper from farming cursors across a pool of accounts
 *       ({@code THREAT_MODEL.md} T-15).</li>
 *   <li>{@code endpointId} — a cursor for the followers list cannot be replayed against the posts
 *       list, where it might mean something different.</li>
 *   <li>{@code filterHash} — changing the sort or the filter invalidates the cursor rather than
 *       silently returning an inconsistent page.</li>
 * </ul>
 *
 * @param sortKey     the primary sort value of the last item on the previous page
 * @param lastId      tiebreaker, so equal sort keys still paginate deterministically
 * @param principalId the account the cursor was issued to; {@code null} for an anonymous read
 * @param endpointId  a stable endpoint identifier, e.g. {@code feed.home}
 * @param filterHash  hash of the query's sort and filter parameters
 * @param issuedAt    used to enforce the 1-hour TTL
 */
public record Cursor(
        String sortKey,
        UUID lastId,
        UUID principalId,
        String endpointId,
        String filterHash,
        Instant issuedAt
) {

    /** Cursor over a timestamp-ordered list, which is most of them. */
    public static Cursor ofInstant(Instant sortValue,
                                   UUID lastId,
                                   UUID principalId,
                                   String endpointId,
                                   String filterHash,
                                   Instant now) {
        return new Cursor(String.valueOf(sortValue.toEpochMilli()), lastId,
                principalId, endpointId, filterHash, now);
    }

    /** Cursor over a numeric score, used by ranked feeds. */
    public static Cursor ofScore(double score,
                                 UUID lastId,
                                 UUID principalId,
                                 String endpointId,
                                 String filterHash,
                                 Instant now) {
        return new Cursor(Double.toString(score), lastId,
                principalId, endpointId, filterHash, now);
    }

    public Instant sortKeyAsInstant() {
        return Instant.ofEpochMilli(Long.parseLong(sortKey));
    }

    public double sortKeyAsDouble() {
        return Double.parseDouble(sortKey);
    }

    /**
     * True when this cursor was issued to {@code principalId} for {@code endpointId} with the same
     * filters. Checked by {@link SignedCursor} on every decode.
     */
    public boolean matches(UUID principalId, String endpointId, String filterHash) {
        boolean sameOwner = this.principalId == null
                ? principalId == null
                : this.principalId.equals(principalId);
        return sameOwner
                && this.endpointId.equals(endpointId)
                && this.filterHash.equals(filterHash);
    }
}
