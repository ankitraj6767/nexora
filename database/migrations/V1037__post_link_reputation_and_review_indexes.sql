-- =============================================================================
-- V1037 — Link reputation on posts, and the indexes the new staff lists read.
-- =============================================================================

-- A post whose body links to a SUSPICIOUS domain is allowed and demoted. The flag is
-- the demotion input the feed ranker reads in one batched query per page
-- (PostCandidates.suspiciousLinkAmong); recomputed from the body on every edit.
ALTER TABLE posts_post
    ADD COLUMN link_suspicious boolean NOT NULL DEFAULT false;

CREATE INDEX posts_post_link_suspicious_idx ON posts_post (id) WHERE link_suspicious;

-- The moderation case list (GET /api/v1/moderation/cases) sorts newest first with an
-- id tiebreak for its keyset cursor, optionally narrowed to escalated cases.
CREATE INDEX IF NOT EXISTS moderation_case_list_idx ON moderation_case (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS moderation_case_subject_list_idx
    ON moderation_case (subject_user_id, created_at DESC) WHERE subject_user_id IS NOT NULL;

-- The dead-letter list pages newest first across resolved and unresolved rows.
CREATE INDEX IF NOT EXISTS platform_dead_letter_list_idx ON platform_dead_letter_event (created_at DESC, id DESC);

-- The data-request admin list.
CREATE INDEX IF NOT EXISTS privacy_data_request_list_idx ON privacy_data_request (created_at DESC, id DESC);
