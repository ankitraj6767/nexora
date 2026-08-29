-- ===========================================================================
-- V1019 — feed engagement counts and the seen-marker read path
--
-- Closes two gaps that made the ranker quieter than it looks. Both were recorded
-- in TODO.md rather than hidden, and both are the same shape: a scoring term
-- whose input was never supplied, so the term contributed a constant.
--
--   1. engagement. FeedRanker.engagementQuality reads reactionCount and
--      commentCount off its Candidate, and FeedService passed literal zeros
--      because loading them meant a query per post or a join across a module
--      boundary. With both at zero, engagementQuality returned exactly 0 for
--      every candidate AND contentQuality was pinned to its no-engagement
--      branch — two of nine terms inert, not one.
--
--   2. seen. FeedRanker.repetition applies a 0.8 penalty to an already-seen
--      post. feed_seen_marker has existed since V1006 with no writer and no
--      reader anywhere in the codebase, so that penalty never applied and a
--      post could lead the feed indefinitely.
--
-- Neither is a schema bug. This migration adds what the read path needs to
-- supply the two inputs cheaply.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- feed_timeline_entry: denormalised engagement
--
-- The counts are copied here rather than joined for the reason the author_id
-- column already documents: the feed module owns this table and must not join
-- across a module boundary to rank (MODULE_BOUNDARIES.md section 5.3). The
-- alternative considered and rejected was a batch count-by-post-ids port on
-- `posts` called once per page — cheaper to write, but it makes every feed page
-- depend on a second module's read path being fast, and it would still be one
-- extra round trip on the hottest query in the product.
--
-- NOT NULL DEFAULT 0 rather than nullable. A null count would have to mean
-- "unknown", and the ranker would then need a policy for unknown — which is
-- how a scoring term acquires a branch nobody can explain. Zero is also the
-- truth for a post at fan-out time: it has no engagement yet.
--
-- These are a CACHE, and the column comments say so. posts_post.reaction_count
-- is itself reconciled rather than trusted absolutely, and this is a copy of a
-- copy. It is used only for ranking, where being a few seconds stale changes an
-- ordering slightly; the counts a client renders come from PostView during
-- hydration, which reads the post row.
-- ---------------------------------------------------------------------------

ALTER TABLE feed_timeline_entry
    ADD COLUMN reaction_count integer NOT NULL DEFAULT 0,
    ADD COLUMN comment_count  integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN feed_timeline_entry.reaction_count IS
    'Denormalised cache of posts_post.reaction_count, for the ranker''s engagement term only. '
    'Refreshed by FeedEngagementHandler from the authoritative row; never authoritative itself. '
    'A client renders the count from PostView, which reads posts_post.';
COMMENT ON COLUMN feed_timeline_entry.comment_count IS
    'Denormalised cache of posts_post.comment_count. See reaction_count.';

-- The refresh is UPDATE ... WHERE post_id = ?, which touches every viewer's copy
-- of one post. Every existing index on this table leads with user_id or
-- author_id, so without this the refresh is a sequential scan on a table with a
-- row per follower per post — the single most expensive thing this migration
-- could have introduced.
--
-- Deliberately not covering: the update reads nothing but the key.
CREATE INDEX feed_timeline_entry_post_idx ON feed_timeline_entry (post_id);

-- Backfill from the authoritative rows, so ranking does not have to wait for
-- each post to next be reacted to before its engagement counts.
--
-- A join across the module boundary, which is exactly what the runtime path
-- avoids — and correct here, because a migration is not the runtime path. It
-- runs once, with the schema held still, and the alternative is a feed that
-- ranks every pre-existing post as though nobody had ever engaged with it.
UPDATE feed_timeline_entry entry
   SET reaction_count = GREATEST(0, post.reaction_count),
       comment_count  = GREATEST(0, post.comment_count)
  FROM posts_post post
 WHERE post.id = entry.post_id
   AND (post.reaction_count <> 0 OR post.comment_count <> 0);

-- ---------------------------------------------------------------------------
-- feed_seen_marker: retention, and a reason to believe the reaper runs
--
-- The table itself is unchanged from V1006. What it lacked was a writer, a
-- reader and a reaper; those are Java. The one thing needed here is the index
-- for the per-viewer read: the ranker asks "which of these 60 candidate posts
-- has this viewer already seen", and the primary key (user_id, post_id) already
-- serves that as an index-only scan.
--
-- So there is no new index. This block exists to record that the absence was
-- checked rather than overlooked: feed_seen_marker_pkey covers the read path and
-- feed_seen_marker_reaper_idx (seen_at) covers the retention sweep.
-- ---------------------------------------------------------------------------

COMMENT ON TABLE feed_seen_marker IS
    'Impressions, written by POST /api/v1/feed/impressions. Input to the ranker''s repetition penalty: '
    'a seen post is pushed down, never removed. Retained nexora.feed.seen-marker-retention (7 days) '
    'by FeedMaintenanceWorker.';
