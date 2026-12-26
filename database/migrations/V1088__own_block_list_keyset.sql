-- Owner-only block management keyset, with deterministic same-time ordering.
-- Additive: retain the existing recent index and every existing block unchanged.
CREATE INDEX socialgraph_block_blocker_keyset_idx
    ON socialgraph_block (blocker_id, created_at DESC, blocked_id DESC);
