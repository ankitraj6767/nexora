-- =============================================================================
-- V1059 — Keyset indexes for the caller's own graph lists and a profile's
--         Communities tab.
-- =============================================================================
-- GET /api/v1/graph/mutes, /graph/restrictions and /graph/close-friends page the
-- caller's own rows newest first on (created_at, other_user_id), with the other
-- side's id as the tiebreak (unique per owner: socialgraph_mute_user_unique and
-- the two primary keys). V1004 indexed these tables by owner alone, so every
-- page was a sort of the owner's whole list; with these a page is one range
-- scan, the same shape V1038 gave the follower lists.
--
-- The mute index is partial on muted_id IS NOT NULL: keyword mutes live in the
-- same table and are never on this list. Expiry is filtered on the same scan.
-- =============================================================================
CREATE INDEX IF NOT EXISTS socialgraph_mute_user_keyset_idx
    ON socialgraph_mute (muter_id, created_at DESC, muted_id DESC) WHERE muted_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS socialgraph_restrict_owner_keyset_idx
    ON socialgraph_restrict (owner_id, created_at DESC, target_id DESC);

CREATE INDEX IF NOT EXISTS socialgraph_close_friend_owner_keyset_idx
    ON socialgraph_close_friend (owner_id, created_at DESC, target_id DESC);

-- GET /api/v1/communities/joined-by/{userId} pages one account's active
-- memberships newest first on (joined_at, community_id). The V1009
-- communities_membership_user_idx (user_id) WHERE status = 'ACTIVE' is a prefix
-- of this with the same predicate, so it is dropped, as V1038 dropped the
-- indexes it superseded.
CREATE INDEX IF NOT EXISTS communities_membership_user_keyset_idx
    ON communities_membership (user_id, joined_at DESC, community_id DESC) WHERE status = 'ACTIVE';
DROP INDEX IF EXISTS communities_membership_user_idx;
