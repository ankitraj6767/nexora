-- ============================================================================
-- V1053: socialgraph_counter becomes the read path, so it is backfilled here.
--
-- From this release every edge change (follow, unfollow, approve, block cascade,
-- unfriend, friendship, invite redemption, account erasure) adjusts
-- socialgraph_counter in the SAME transaction as the edge row
-- (socialgraph.infrastructure.GraphCounterStore), and SocialGraph.counts reads the
-- row instead of issuing three COUNT(*) queries. The table existed since V1004
-- but nothing wrote it, so every row is recomputed from the edges below.
--
-- post_count is not touched: posts does not maintain it and nothing reads it.
--
-- Recompute, not increment: zero every row first, then upsert the true counts, so
-- running this against a table with stale rows converges on the edges rather than
-- adding to whatever was there. Both statements run in the migration's single
-- transaction.
--
-- Rolling deploys: an old instance that is still serving writes while this runs
-- does not maintain counters, so an edge change that lands between this backfill
-- and the last old instance draining shows up as drift. GraphCounterReconciliation-
-- Worker reports it (log + nexora_graph_counter_reconciliation_total{outcome=
-- "drifted"} + a socialgraph_counter_drift row). The repair path needs no admin
-- route: either set NEXORA_GRAPH_COUNTER_REPAIR=true for one reconciliation cycle
-- (it repairs only what it has just reported, and stamps corrected_at), or run the
-- recompute below for the named user_id as the migration owner.
--
--   UPDATE socialgraph_counter c SET
--       follower_count  = (SELECT count(*) FROM socialgraph_follow f
--                           WHERE f.followee_id = c.user_id AND f.state = 'ACTIVE'),
--       following_count = (SELECT count(*) FROM socialgraph_follow f
--                           WHERE f.follower_id = c.user_id AND f.state = 'ACTIVE'),
--       friend_count    = (SELECT count(*) FROM socialgraph_friendship s
--                           WHERE s.user_a_id = c.user_id OR s.user_b_id = c.user_id),
--       updated_at = now()
--    WHERE c.user_id = '<user id>';
--
-- No new table, so no grant or append-only policy change: nexora_app already has
-- DML on socialgraph_counter and socialgraph_counter_drift (V1050).
-- ============================================================================

UPDATE socialgraph_counter
   SET follower_count = 0, following_count = 0, friend_count = 0, updated_at = now()
 WHERE follower_count <> 0 OR following_count <> 0 OR friend_count <> 0;

INSERT INTO socialgraph_counter (user_id, follower_count, following_count, friend_count, updated_at)
SELECT uid, sum(followers)::int, sum(following)::int, sum(friends)::int, now()
  FROM (
        SELECT followee_id AS uid, count(*) AS followers, 0 AS following, 0 AS friends
          FROM socialgraph_follow WHERE state = 'ACTIVE' GROUP BY followee_id
        UNION ALL
        SELECT follower_id, 0, count(*), 0
          FROM socialgraph_follow WHERE state = 'ACTIVE' GROUP BY follower_id
        UNION ALL
        SELECT user_a_id, 0, 0, count(*) FROM socialgraph_friendship GROUP BY user_a_id
        UNION ALL
        SELECT user_b_id, 0, 0, count(*) FROM socialgraph_friendship GROUP BY user_b_id
       ) edges
 GROUP BY uid
ON CONFLICT (user_id) DO UPDATE SET
    follower_count  = EXCLUDED.follower_count,
    following_count = EXCLUDED.following_count,
    friend_count    = EXCLUDED.friend_count,
    updated_at      = EXCLUDED.updated_at;

COMMENT ON TABLE socialgraph_counter IS
    'Denormalised graph counters, adjusted in the same transaction as every edge change '
    '(GraphCounterStore) and backfilled by V1053. GraphCounterReconciliationWorker reports drift '
    'into socialgraph_counter_drift and repairs only when NEXORA_GRAPH_COUNTER_REPAIR=true.';

-- The reconciliation worker de-duplicates open findings on this shape before inserting another.
CREATE INDEX IF NOT EXISTS socialgraph_counter_drift_open_user_idx
    ON socialgraph_counter_drift (user_id, counter_name) WHERE corrected_at IS NULL;
