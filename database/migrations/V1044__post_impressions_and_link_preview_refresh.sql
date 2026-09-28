-- =============================================================================
-- V1044 — Per-post impressions get a writer; link previews get a refresh.
--
-- 1. posts_post.impression_count (V1005) has existed with no writer. feed now
--    aggregates newly recorded feed_seen_marker rows (FeedImpressionWorker) and
--    flushes them through posts.api.PostImpressionSink. An "impression" is one
--    (viewer, post) marker: the marker's primary key already dedupes re-reports, so a
--    viewer adds at most one impression to a post per seen-marker retention window
--    (seven days). Self-views by the author are not counted.
--
-- 2. Unique viewers, without a list of viewers. A HyperLogLog sketch per post
--    (1024 one-byte registers, ~3% standard error, exact-ish at small counts via
--    linear counting) over a keyed hash of the viewer id. The sketch holds no user
--    id, cannot be enumerated, and is never served — only its estimate is, as
--    posts_post.unique_viewer_count. The key is the server's data-encryption key,
--    domain separated, so the sketch is not a membership oracle for anybody holding
--    only a database dump.
--
-- 3. The aggregation cursor: a seen_at watermark, advanced in the same transaction
--    as the increments it produced, so a crash either applies both or neither — no
--    double counting on restart. Deliberately a timestamp only, with batches cut on
--    whole timestamps (ties included), so the cursor never stores which viewer saw
--    which post — a marker is deleted after seven days and the watermark must not
--    outlive it as a record of a view.
--
-- 4. Link preview refresh. expires_at was written and never read. The worker now
--    also claims OK rows past expires_at (after PENDING rows, bounded), refetches
--    and updates them in place. refresh_failures counts consecutive failed refreshes;
--    the old card keeps rendering until it reaches the configured limit.
-- =============================================================================

-- 1 + 2 -----------------------------------------------------------------------
ALTER TABLE posts_post
    ADD COLUMN unique_viewer_count bigint NOT NULL DEFAULT 0;

CREATE TABLE posts_post_viewer_sketch (
    post_id    uuid        NOT NULL PRIMARY KEY REFERENCES posts_post(id) ON DELETE CASCADE,
    -- HyperLogLog registers, one byte each. Length is fixed by the code (1024).
    registers  bytea       NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT posts_post_viewer_sketch_size CHECK (octet_length(registers) <= 4096)
);
COMMENT ON TABLE posts_post_viewer_sketch IS
    'HyperLogLog sketch of keyed viewer hashes per post, for posts_post.unique_viewer_count. Holds no user '
    'id and is never served. Written only by posts.PostImpressionService, fed by feed.FeedImpressionWorker.';

-- 3 ---------------------------------------------------------------------------
CREATE TABLE feed_impression_cursor (
    name        varchar(32) NOT NULL PRIMARY KEY,
    -- Every marker with seen_at <= this has been counted.
    seen_at     timestamptz NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE feed_impression_cursor IS
    'Watermark over feed_seen_marker.seen_at: every marker at or before it has been counted into '
    'posts_post.impression_count. Advanced in the same transaction as the increments. No user column. '
    'The range reads are served by feed_seen_marker_reaper_idx (seen_at).';
INSERT INTO feed_impression_cursor (name, seen_at)
VALUES ('post-impressions', 'epoch')
ON CONFLICT (name) DO NOTHING;

-- 4 ---------------------------------------------------------------------------
ALTER TABLE posts_link_preview
    ADD COLUMN refresh_failures smallint NOT NULL DEFAULT 0;
-- The refresh claim: OK rows past expiry, soonest-expired first.
CREATE INDEX IF NOT EXISTS posts_link_preview_refresh_idx
    ON posts_link_preview (expires_at) WHERE fetch_status = 'OK';
