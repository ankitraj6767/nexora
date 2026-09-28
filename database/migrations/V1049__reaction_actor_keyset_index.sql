-- =============================================================================
-- V1049 — Keyset index for the paged reactions sheet.
-- =============================================================================
-- GET /api/v1/reactions/{type}/{id}/actors/page pages newest first on
-- (created_at, actor_id). actor_id is the tiebreak because the V1005 unique index
-- (target_type, target_id, actor_id) makes it unique per target and it is already
-- in the response. Without this the ORDER BY is a sort of every reaction on the
-- target per page; with it a page is one range scan. The optional ?type= filter
-- is applied as a filter on the same scan.
-- =============================================================================
CREATE INDEX IF NOT EXISTS reactions_reaction_target_recent_idx
    ON reactions_reaction (target_type, target_id, created_at DESC, actor_id DESC);
