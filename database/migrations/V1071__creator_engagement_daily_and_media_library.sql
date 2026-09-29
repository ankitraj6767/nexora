-- =============================================================================
-- V1071 — Creator Studio: a daily engagement series, a cross-post held-comment
--         queue and a media library (GET /creators/me/engagement/series,
--         GET /creators/me/comments/held, GET /media/mine).
-- =============================================================================
-- Three of the four series figures are already history in their own tables and
-- only need an index that reaches them by post and day:
--
--   reactions  reactions_reaction.created_at, via the existing
--              reactions_reaction_target_recent_idx (V1049). No change here.
--   comments   comments_comment.created_at. The existing (post_id, created_at)
--              indexes are top-level only (depth = 0); a reply is engagement too,
--              so the published-and-live predicate gets its own index below.
--   shares     posts_post rows of kind REPOST / QUOTE pointing at the post.
--              posts_post_original_idx has no created_at, so a window would read
--              every share the post ever had; the index below bounds it.
--
-- The fourth, impressions, has no history anywhere: posts_post.impression_count
-- is cumulative and feed_seen_marker expires after seven days. posts_impression_daily
-- is the lightweight counter for exactly that, keyed by the post's AUTHOR (the
-- account that wrote it — for a page post, the person who published it, which is
-- also who /posts/mine lists it for). One upsert per author per impression batch,
-- written by posts.PostImpressionService in the same transaction that increments
-- impression_count, so the two cannot disagree about a batch. The day is the UTC
-- day the batch was counted (the aggregator runs about a minute behind the seen
-- markers), not the instant of each view: the batch carries no per-view time.
--
-- Counts only: no viewer id, no post id. Impressions before this migration are
-- not in it, and the series says so rather than spreading impression_count
-- across days it was not measured on. Covered by PostAccountErasure (author_id)
-- and exported by PostAccountExport.
--
-- The held-comment and media-library lists are keyset-paged on (created_at, id);
-- the two indexes below carry the id tie-break the existing ones lack.
--
-- Grants: the default privileges from V1050 give nexora_app DML on the new table.
-- It is not append-only (rows are upserted), so nexora_append_only_policy is
-- unchanged. No other table is altered.
-- =============================================================================

CREATE TABLE posts_impression_daily (
    author_id   uuid        NOT NULL,
    day         date        NOT NULL,
    impressions bigint      NOT NULL DEFAULT 0,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT posts_impression_daily_pkey PRIMARY KEY (author_id, day),
    CONSTRAINT posts_impression_daily_nonnegative CHECK (impressions >= 0)
);
COMMENT ON TABLE posts_impression_daily IS
    'Impressions counted per UTC day, summed over every post by author_id. Written only by '
    'posts.PostImpressionService alongside posts_post.impression_count; read by '
    'posts.api.CreatorContent for GET /creators/me/engagement/series. No viewer or post id. V1071.';

-- Comments on a set of posts per day: every published, live comment including replies.
CREATE INDEX IF NOT EXISTS comments_comment_post_published_created_idx
    ON comments_comment (post_id, created_at)
    WHERE deleted_at IS NULL AND state = 'PUBLISHED';

-- The creator's held queue across posts, oldest first, keyset on (created_at, id).
CREATE INDEX IF NOT EXISTS comments_comment_held_keyset_idx
    ON comments_comment (post_id, created_at, id)
    WHERE state = 'HELD' AND deleted_at IS NULL;

-- Reposts and quotes of a set of posts within a window.
CREATE INDEX IF NOT EXISTS posts_post_original_created_idx
    ON posts_post (original_post_id, created_at)
    WHERE original_post_id IS NOT NULL AND deleted_at IS NULL AND state = 'PUBLISHED';

-- The owner's media library, newest first, keyset on (created_at, id).
CREATE INDEX IF NOT EXISTS media_asset_owner_keyset_idx
    ON media_asset (owner_id, created_at DESC, id DESC)
    WHERE deleted_at IS NULL;
