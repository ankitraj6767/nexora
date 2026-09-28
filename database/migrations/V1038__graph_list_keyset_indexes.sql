-- =============================================================================
-- V1038 — Keyset indexes for the graph lists.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Graph lists: GET /api/v1/graph/{followers,following,friends}/{id}?before=&beforeId=
--
-- The lists page on (created_at, other side's id), newest first — the other side's
-- id is the tiebreak because it is unique per account and already in the response.
-- The V1004 list indexes stop at created_at, so a page boundary that falls inside a
-- run of equal timestamps is resolved by a heap filter instead of the index. These
-- carry the tiebreak in the same direction as the ORDER BY, so a page is one range
-- scan with no sort.
--
-- Each replaces a V1004 index that is a strict prefix of it (same leading columns,
-- same partial predicate), so nothing that read the old one loses its plan.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS socialgraph_follow_followers_keyset_idx
    ON socialgraph_follow (followee_id, created_at DESC, follower_id DESC) WHERE state = 'ACTIVE';
DROP INDEX IF EXISTS socialgraph_follow_followers_list_idx;

CREATE INDEX IF NOT EXISTS socialgraph_follow_following_keyset_idx
    ON socialgraph_follow (follower_id, created_at DESC, followee_id DESC) WHERE state = 'ACTIVE';
DROP INDEX IF EXISTS socialgraph_follow_following_list_idx;

-- A friendship is one row under canonical order, so the friends list reads both
-- sides (FriendshipRepository.findByUser: one UNION ALL branch per index).
CREATE INDEX IF NOT EXISTS socialgraph_friendship_a_keyset_idx
    ON socialgraph_friendship (user_a_id, created_at DESC, user_b_id DESC);
DROP INDEX IF EXISTS socialgraph_friendship_a_recent_idx;

CREATE INDEX IF NOT EXISTS socialgraph_friendship_b_keyset_idx
    ON socialgraph_friendship (user_b_id, created_at DESC, user_a_id DESC);
DROP INDEX IF EXISTS socialgraph_friendship_b_recent_idx;
