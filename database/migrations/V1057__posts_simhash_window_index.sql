-- =============================================================================
-- V1057 — Window index for the moderation console's near-duplicate clusters.
-- =============================================================================
-- GET /api/v1/moderation/duplicates groups the last N hours of posts by simhash
-- (posts.api.DuplicateClusters). The only created_at indexes on posts_post are
-- partial (public, per author, per community), so without this the window was a
-- sequential scan of the whole table. Partial on simhash IS NOT NULL (a post with
-- no body has no hash and can never be in a cluster), and covering simhash and
-- author_id so the GROUP BY is answered from the index.
-- =============================================================================
CREATE INDEX IF NOT EXISTS posts_post_simhash_window_idx
    ON posts_post (created_at DESC) INCLUDE (simhash, author_id)
    WHERE simhash IS NOT NULL;
