-- =============================================================================
-- V1040 - Indexes for the staff moderation browse surfaces
--
-- GET /api/v1/moderation/reports and GET /api/v1/moderation/cases are keyset-paged
-- on (created_at DESC, id DESC). Neither table had an index in that order:
-- moderation_report is indexed by case, reporter and target, and moderation_case by
-- queue, subject, target and SLA. Without these, the first page of either list is a
-- sort of the whole table. The decision list already has its index (V1036).
--
-- Plain CREATE INDEX (not CONCURRENTLY) because Flyway runs each migration in a
-- transaction, matching every other index migration in this directory.
-- =============================================================================

CREATE INDEX IF NOT EXISTS moderation_report_created_idx
    ON moderation_report (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS moderation_case_created_idx
    ON moderation_case (created_at DESC, id DESC);
