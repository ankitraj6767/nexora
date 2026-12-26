-- Read-time quarantine expiry means a live public/restricted community may have a non-null
-- historical quarantine marker even though it is discoverable now. The old PUBLIC/null-marker
-- partial index cannot serve the entire current query, nor its exact (member_count,id) keyset.
-- Keep existing indexes for their existing callers. Quarantine eligibility is still checked
-- in the query; the new index provides ordered bounded candidates, never a visibility grant.
CREATE INDEX communities_discovery_current_keyset_idx
    ON communities_community (member_count DESC, id DESC)
    WHERE deleted_at IS NULL AND visibility IN ('PUBLIC', 'RESTRICTED');
