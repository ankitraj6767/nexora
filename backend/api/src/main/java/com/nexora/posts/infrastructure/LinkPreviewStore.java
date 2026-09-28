package com.nexora.posts.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * {@code posts_link_preview} and {@code posts_post_link_preview}.
 *
 * <p>JDBC rather than JPA for the reason {@link HashtagStore} gives: every operation is an upsert, a claim with
 * {@code SKIP LOCKED}, or a batch read, and none of them wants an entity with a lifecycle.
 *
 * <h2>Every write is one statement</h2>
 * The worker calls {@link #claim} and {@link #complete} outside any transaction, deliberately: the fetch between
 * them takes seconds, and holding a transaction — let alone a row lock — across a third party's response time is
 * how one slow site pins a connection and delays vacuum. Each method here is therefore atomic on its own, and the
 * claim's lease ({@code next_attempt_at}) is what stops two workers fetching the same row, not a lock.
 */
@Repository
public class LinkPreviewStore {

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate named;

    public LinkPreviewStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    // ------------------------------------------------------------------ enqueue

    /**
     * A post's first link, in body order, as {@code posts_entity} recorded it at publish time. Empty for a post
     * without one. Served by {@code posts_entity_post_idx (post_id, offset_start)}.
     */
    public Optional<String> firstLinkOf(UUID postId) {
        List<String> rows = jdbc.queryForList("""
                SELECT url FROM posts_entity
                 WHERE post_id = ? AND kind = 'LINK' AND url IS NOT NULL
                 ORDER BY offset_start
                 LIMIT 1
                """, String.class, postId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    /**
     * Points a post at the preview for a URL, creating the preview row as {@code PENDING} when this URL has never
     * been seen. Idempotent: a redelivered event, or a second post linking the same page, changes nothing and
     * fetches nothing new.
     *
     * <p>Two statements rather than one CTE, on purpose. In a single statement the lookup half runs on the snapshot
     * taken when the statement began, so when a concurrent transaction inserted the same URL first, the insert half
     * yields nothing and the lookup cannot see the winner — and the post would silently get no preview. The second
     * statement takes a fresh snapshot under READ COMMITTED and finds it.
     */
    public void attach(UUID postId, UUID newPreviewId, String normalizedUrl, byte[] urlHash, String domain,
                       Instant now) {
        jdbc.update("""
                INSERT INTO posts_link_preview (id, normalized_url, url_hash, domain, fetch_status, created_at)
                VALUES (?, ?, ?, ?, 'PENDING', ?)
                ON CONFLICT (url_hash) DO NOTHING
                """, newPreviewId, normalizedUrl, urlHash, domain, now.atOffset(ZoneOffset.UTC));
        jdbc.update("""
                INSERT INTO posts_post_link_preview (post_id, preview_id, created_at)
                SELECT ?, id, ? FROM posts_link_preview WHERE url_hash = ?
                ON CONFLICT (post_id) DO UPDATE SET preview_id = EXCLUDED.preview_id
                """, postId, now.atOffset(ZoneOffset.UTC), urlHash);
    }

    /** Removes a post's preview link — its body changed and the first link may be a different page, or none. */
    public int detach(UUID postId) {
        return jdbc.update("DELETE FROM posts_post_link_preview WHERE post_id = ?", postId);
    }

    // ------------------------------------------------------------------ the worker

    /**
     * One claimed row. {@code attempts} already includes this claim.
     *
     * @param refresh true for an {@code OK} card claimed because it expired. Then {@code attempts} is this refresh
     *                attempt's number ({@code refresh_failures + 1}), and every settle goes through the refresh
     *                methods, which are guarded on {@code OK} rather than {@code PENDING}
     */
    public record Claimed(UUID id, String normalizedUrl, String domain, int attempts, boolean refresh) {

        /** A first fetch of a pending row. */
        public Claimed(UUID id, String normalizedUrl, String domain, int attempts) {
            this(id, normalizedUrl, domain, attempts, false);
        }
    }

    /**
     * Claims up to {@code limit} pending rows whose lease has lapsed, oldest first, and leases them until
     * {@code leaseUntil}.
     *
     * <p>{@code FOR UPDATE SKIP LOCKED} inside the one {@code UPDATE … RETURNING}, so two workers racing for the same
     * rows take disjoint sets; the lock ends with the statement and the lease carries the claim from there. A worker
     * that dies mid-fetch leaves rows that come back when the lease runs out. Served by
     * {@code posts_link_preview_pending_idx}.
     */
    public List<Claimed> claim(Instant now, Instant leaseUntil, int limit) {
        return named.query("""
                UPDATE posts_link_preview p
                   SET attempts = p.attempts + 1, next_attempt_at = :leaseUntil
                 WHERE p.id IN (
                        SELECT id FROM posts_link_preview
                         WHERE fetch_status = 'PENDING'
                           AND (next_attempt_at IS NULL OR next_attempt_at <= :now)
                         ORDER BY created_at
                         LIMIT :limit
                           FOR UPDATE SKIP LOCKED)
                RETURNING p.id, p.normalized_url, p.domain, p.attempts
                """, new MapSqlParameterSource()
                        .addValue("now", now.atOffset(ZoneOffset.UTC))
                        .addValue("leaseUntil", leaseUntil.atOffset(ZoneOffset.UTC))
                        .addValue("limit", limit),
                (rs, row) -> new Claimed(rs.getObject("id", UUID.class), rs.getString("normalized_url"),
                        rs.getString("domain"), rs.getInt("attempts")));
    }

    /** The parts of a page this product keeps. Never headers, never the body. */
    public record Unfurled(String title, String description, String siteName, String imageUrl) {
    }

    /** Settles a claimed row as {@code OK}. Guarded on {@code PENDING} so a late worker cannot overwrite a verdict. */
    public int complete(UUID id, Unfurled unfurled, Instant now, Instant expiresAt) {
        return jdbc.update("""
                UPDATE posts_link_preview
                   SET fetch_status = 'OK', title = ?, description = ?, site_name = ?, image_url = ?,
                       fetched_at = ?, expires_at = ?, next_attempt_at = NULL
                 WHERE id = ? AND fetch_status = 'PENDING'
                """, unfurled.title(), unfurled.description(), unfurled.siteName(), unfurled.imageUrl(),
                now.atOffset(ZoneOffset.UTC), expiresAt.atOffset(ZoneOffset.UTC), id);
    }

    /**
     * Settles a claimed row as {@code FAILED} or {@code BLOCKED}. Terminal: nothing retries either. A blocked row is
     * never fetched again for any post, which is the point of keeping it.
     */
    public int settle(UUID id, String status, Instant now) {
        if (!"FAILED".equals(status) && !"BLOCKED".equals(status)) {
            throw new IllegalArgumentException("settle takes FAILED or BLOCKED, not " + status);
        }
        return jdbc.update("""
                UPDATE posts_link_preview
                   SET fetch_status = ?, fetched_at = ?, next_attempt_at = NULL
                 WHERE id = ? AND fetch_status = 'PENDING'
                """, status, now.atOffset(ZoneOffset.UTC), id);
    }

    /** Leaves a row {@code PENDING} and schedules its next attempt. */
    public int retryAt(UUID id, Instant nextAttemptAt) {
        return jdbc.update("""
                UPDATE posts_link_preview SET next_attempt_at = ?
                 WHERE id = ? AND fetch_status = 'PENDING'
                """, nextAttemptAt.atOffset(ZoneOffset.UTC), id);
    }

    // ------------------------------------------------------------------ refresh

    /**
     * Claims up to {@code limit} {@code OK} cards whose {@code expires_at} has passed, soonest-expired first, and
     * leases them until {@code leaseUntil}. The row stays {@code OK} throughout, so the old card keeps rendering while
     * it is refetched. Same {@code SKIP LOCKED} claim as {@link #claim}; served by {@code posts_link_preview_refresh_idx}.
     */
    public List<Claimed> claimExpired(Instant now, Instant leaseUntil, int limit) {
        if (limit <= 0) {
            return List.of();
        }
        return named.query("""
                UPDATE posts_link_preview p
                   SET next_attempt_at = :leaseUntil
                 WHERE p.id IN (
                        SELECT id FROM posts_link_preview
                         WHERE fetch_status = 'OK'
                           AND expires_at <= :now
                           AND (next_attempt_at IS NULL OR next_attempt_at <= :now)
                         ORDER BY expires_at
                         LIMIT :limit
                           FOR UPDATE SKIP LOCKED)
                RETURNING p.id, p.normalized_url, p.domain, p.refresh_failures + 1 AS attempts
                """, new MapSqlParameterSource()
                        .addValue("now", now.atOffset(ZoneOffset.UTC))
                        .addValue("leaseUntil", leaseUntil.atOffset(ZoneOffset.UTC))
                        .addValue("limit", limit),
                (rs, row) -> new Claimed(rs.getObject("id", UUID.class), rs.getString("normalized_url"),
                        rs.getString("domain"), rs.getInt("attempts"), true));
    }

    /** Replaces an {@code OK} card in place with a fresh fetch, and resets its failure count. */
    public int refreshed(UUID id, Unfurled unfurled, Instant now, Instant expiresAt) {
        return jdbc.update("""
                UPDATE posts_link_preview
                   SET title = ?, description = ?, site_name = ?, image_url = ?,
                       fetched_at = ?, expires_at = ?, next_attempt_at = NULL, refresh_failures = 0
                 WHERE id = ? AND fetch_status = 'OK'
                """, unfurled.title(), unfurled.description(), unfurled.siteName(), unfurled.imageUrl(),
                now.atOffset(ZoneOffset.UTC), expiresAt.atOffset(ZoneOffset.UTC), id);
    }

    /**
     * Records one failed refresh and schedules the next. The card is untouched and keeps rendering;
     * {@code expires_at} stays in the past, so the row is claimable again once {@code nextAttemptAt} passes.
     */
    public int refreshFailed(UUID id, Instant nextAttemptAt) {
        return jdbc.update("""
                UPDATE posts_link_preview
                   SET refresh_failures = refresh_failures + 1, next_attempt_at = ?
                 WHERE id = ? AND fetch_status = 'OK'
                """, nextAttemptAt.atOffset(ZoneOffset.UTC), id);
    }

    /**
     * Retires an {@code OK} card as {@code FAILED} (it stopped unfurling for long enough) or {@code BLOCKED} (its
     * domain is now refused). Either way it stops rendering — {@link #previewsFor} reads {@code OK} only.
     */
    public int retire(UUID id, String status, Instant now) {
        if (!"FAILED".equals(status) && !"BLOCKED".equals(status)) {
            throw new IllegalArgumentException("retire takes FAILED or BLOCKED, not " + status);
        }
        return jdbc.update("""
                UPDATE posts_link_preview
                   SET fetch_status = ?, fetched_at = ?, next_attempt_at = NULL
                 WHERE id = ? AND fetch_status = 'OK'
                """, status, now.atOffset(ZoneOffset.UTC), id);
    }

    // ------------------------------------------------------------------ reads

    /** A settled preview as a post renders it. */
    public record Preview(String url, String title, String description, String imageUrl, String siteName) {
    }

    /**
     * The {@code OK} previews for a page of posts, in one query. Posts with no link, or whose link is pending,
     * failed or blocked, are absent from the map.
     */
    public Map<UUID, Preview> previewsFor(Collection<UUID> postIds) {
        if (postIds == null || postIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Preview> byPost = new HashMap<>();
        named.query("""
                SELECT l.post_id, p.normalized_url, p.title, p.description, p.image_url, p.site_name
                  FROM posts_post_link_preview l
                  JOIN posts_link_preview p ON p.id = l.preview_id
                 WHERE l.post_id IN (:ids) AND p.fetch_status = 'OK'
                """, new MapSqlParameterSource("ids", postIds), rs -> {
                    byPost.put(rs.getObject("post_id", UUID.class), new Preview(
                            rs.getString("normalized_url"),
                            rs.getString("title"),
                            rs.getString("description"),
                            rs.getString("image_url"),
                            rs.getString("site_name")));
                });
        return byPost;
    }
}
