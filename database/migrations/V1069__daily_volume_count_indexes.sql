-- =============================================================================
-- V1069 — Indexes for the daily volume counts (platform DailyVolumeSource).
-- =============================================================================
-- DailyMetricsWorker now writes posts, comments, short videos, messages, follows,
-- friendships, reports and moderation decisions per UTC day. Each count is asked
-- of the owning module (its DailyVolumeSource reads only its own table), as
--
--     SELECT count(*) FROM <table> WHERE created_at >= :day AND created_at < :next
--
-- for the trailing three days, every hour. Every created_at index these tables
-- had was either partial on a visibility predicate (public, not deleted,
-- published) or led by an owner column (author, sender, conversation), so none
-- could answer an unfiltered day range and each count was a sequential scan.
--
-- moderation_report and moderation_decision already have (created_at DESC, id
-- DESC) indexes (V1040, V1036), which serve the range; nothing is added there.
-- socialgraph_follower_daily is summed by day for follows that were created and
-- then removed (see V1048), and its primary key leads with followee_id.
--
-- Plain CREATE INDEX (not CONCURRENTLY) because Flyway runs each migration in a
-- transaction, matching every other index migration in this directory. On
-- messaging_message (hash-partitioned) the index is created on every partition.
-- =============================================================================
CREATE INDEX IF NOT EXISTS posts_post_created_idx
    ON posts_post (created_at);

CREATE INDEX IF NOT EXISTS comments_comment_created_idx
    ON comments_comment (created_at);

CREATE INDEX IF NOT EXISTS shortvideo_item_created_idx
    ON shortvideo_item (created_at);

CREATE INDEX IF NOT EXISTS messaging_message_created_idx
    ON messaging_message (created_at);

-- Only ACTIVE edges are follows; a PENDING request is not counted until accepted.
CREATE INDEX IF NOT EXISTS socialgraph_follow_created_idx
    ON socialgraph_follow (created_at) WHERE state = 'ACTIVE';

CREATE INDEX IF NOT EXISTS socialgraph_friendship_created_idx
    ON socialgraph_friendship (created_at);

CREATE INDEX IF NOT EXISTS socialgraph_follower_daily_day_idx
    ON socialgraph_follower_daily (day);
