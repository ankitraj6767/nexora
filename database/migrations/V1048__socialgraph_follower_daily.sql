-- =============================================================================
-- V1048 — Daily follower movement, for GET /api/v1/creators/me/followers/series.
-- =============================================================================
-- An unfollow deletes the socialgraph_follow row, so the follow table alone can
-- count follows that still exist (by created_at) and nothing else. The one table
-- that does outlive the edge, socialgraph_follow_churn, keeps one rolling row per
-- PAIR for the anti-spam window (T-18): it has no per-day history and resets, so
-- it cannot answer "how many followers did I lose on the 12th".
--
-- This is the lightweight counter for exactly that, written when an ACTIVE edge
-- is removed (unfollow, or the cascade of a block), one upsert per affected day:
--
--   lost            +1 on the day the edge was removed.
--   gained_removed  +1 on the day the removed edge was CREATED. Added to the count
--                   of surviving edges created that day, so "gained" counts every
--                   follow that began that day rather than only the survivors, and
--                   gained - lost sums to the real change in the follower count.
--
-- Counts only, keyed by the followed account: who unfollowed is never recorded
-- here (GraphEvents.FollowRemoved says nobody is told about an unfollow, and an
-- aggregate per day keeps to that). Pending edges are not followers and are not
-- counted. Removals by account erasure are not recorded, and movement before this
-- migration is only visible as surviving edges; the series documents both.
-- =============================================================================
CREATE TABLE socialgraph_follower_daily (
    followee_id    uuid    NOT NULL,
    day            date    NOT NULL,
    gained_removed integer NOT NULL DEFAULT 0,
    lost           integer NOT NULL DEFAULT 0,

    CONSTRAINT socialgraph_follower_daily_pkey PRIMARY KEY (followee_id, day),
    CONSTRAINT socialgraph_follower_daily_nonnegative CHECK (gained_removed >= 0 AND lost >= 0)
);
