-- Own managed/followed Page lists use a descending timestamp + Page id tuple boundary.
-- Keep the existing user indexes for legacy reads, erasure and other operations.
CREATE INDEX pages_role_own_keyset_idx
    ON pages_role (user_id, created_at DESC, page_id DESC);

CREATE INDEX pages_follower_own_keyset_idx
    ON pages_follower (user_id, created_at DESC, page_id DESC);
