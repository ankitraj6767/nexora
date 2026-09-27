-- ============================================================================
-- V1033: CONTENT_REACH_LIMIT, keyed by content
--
-- Until now a reach-limit decision left nothing behind but a moderation_decision row hanging off a case. No
-- surface could look up "is this post reach-limited" by post id, so the enforcement changed nothing — the one
-- reach-reducing action whose whole purpose is distribution had no effect on distribution.
--
-- This is deliberately NOT a moderation_safety_label. A label is read by the privacy evaluator and gates the
-- content for every viewer, including the author's own followers. A reach limit must not: the content stays
-- readable where it was readable, and only the surfaces that decide how far it travels read this table
-- (moderation.api.ReachLimits) — the ranked home feed demotes it, discover / trending / recommendations
-- exclude it.
--
-- Written by EnforcementService.apply for CONTENT_REACH_LIMIT; lifted (never deleted) by
-- EnforcementService.reverse on a successful appeal, and marked lifted by ModerationMaintenanceWorker once
-- expires_at passes. The read path checks expires_at itself, so a late sweep never extends a limit.
-- ============================================================================

CREATE TABLE moderation_reach_limit (
    id           uuid        NOT NULL PRIMARY KEY,
    content_type varchar(24) NOT NULL,
    content_id   uuid        NOT NULL,
    decision_id  uuid            NULL REFERENCES moderation_decision(id) ON DELETE SET NULL,
    case_id      uuid            NULL REFERENCES moderation_case(id) ON DELETE SET NULL,
    applied_at   timestamptz NOT NULL DEFAULT now(),
    -- Null means until lifted. Absolute, like every other enforcement expiry.
    expires_at   timestamptz     NULL,
    lifted_at    timestamptz     NULL,
    -- The reviewer who lifted it; null when it expired. Staff id, never the content's author.
    lifted_by    uuid            NULL,

    CONSTRAINT moderation_reach_limit_content_type_valid CHECK (content_type IN (
        'POST', 'COMMENT', 'MESSAGE', 'STORY', 'SHORT_VIDEO', 'PROFILE', 'COMMUNITY', 'PAGE'
    )),
    CONSTRAINT moderation_reach_limit_expiry_after_apply
        CHECK (expires_at IS NULL OR expires_at > applied_at)
);

COMMENT ON TABLE moderation_reach_limit IS
    'CONTENT_REACH_LIMIT by content id. Read only by distribution surfaces (feed ranking demotes; discover, '
    'trending and recommendations exclude). Not a safety label: never gates reading.';

-- The batch lookup every feed page makes: "which of these sixty posts are limited".
CREATE INDEX moderation_reach_limit_active_idx
    ON moderation_reach_limit (content_type, content_id)
    WHERE lifted_at IS NULL;

CREATE INDEX moderation_reach_limit_decision_idx ON moderation_reach_limit (decision_id);

-- The expiry sweep.
CREATE INDEX moderation_reach_limit_expiry_idx ON moderation_reach_limit (expires_at)
    WHERE lifted_at IS NULL AND expires_at IS NOT NULL;
