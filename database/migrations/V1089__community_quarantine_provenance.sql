-- Additive provenance for the staged, disabled-by-default community quarantine workflow.
-- Existing quarantined rows remain legacy indefinite quarantines. Existing decision rows do not gain
-- approval eligibility; only a newly issued, fully supported workflow may explicitly mark version 1.
ALTER TABLE communities_community
    ADD COLUMN quarantine_decision_id uuid,
    ADD COLUMN quarantine_expires_at timestamptz,
    ADD CONSTRAINT communities_quarantine_provenance_valid CHECK (
        (quarantine_decision_id IS NULL AND quarantine_expires_at IS NULL)
        OR (quarantine_decision_id IS NOT NULL AND quarantine_expires_at IS NOT NULL
            AND quarantined_at IS NOT NULL AND quarantine_case_id IS NOT NULL
            AND quarantine_expires_at - quarantined_at IN (interval '24 hours', interval '168 hours'))
    );

CREATE UNIQUE INDEX communities_quarantine_decision_unique
    ON communities_community (quarantine_decision_id)
    WHERE quarantine_decision_id IS NOT NULL;

CREATE INDEX communities_quarantine_expiry_idx
    ON communities_community (quarantine_expires_at, id)
    WHERE quarantine_decision_id IS NOT NULL AND quarantine_expires_at IS NOT NULL;

-- Durable idempotence after a quarantine expires or is reversed: never forget the decision key.
-- No owner or reviewer identifiers are copied; moderation retains those on its own decision.
CREATE TABLE communities_quarantine_receipt (
    decision_id uuid NOT NULL PRIMARY KEY,
    community_id uuid NOT NULL REFERENCES communities_community(id) ON DELETE CASCADE,
    case_id uuid NOT NULL,
    applied_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    ended_at timestamptz,
    end_reason varchar(16),
    CONSTRAINT communities_quarantine_receipt_duration_valid CHECK (
        expires_at - applied_at IN (interval '24 hours', interval '168 hours')
    ),
    CONSTRAINT communities_quarantine_receipt_end_valid CHECK (
        (ended_at IS NULL AND end_reason IS NULL)
        OR (ended_at IS NOT NULL AND end_reason IS NOT NULL
            AND ended_at >= applied_at AND ended_at <= expires_at
            AND end_reason IN ('REVERSED', 'EXPIRED'))
    )
);

CREATE INDEX communities_quarantine_receipt_community_idx
    ON communities_quarantine_receipt (community_id, applied_at DESC);

ALTER TABLE moderation_decision
    ADD COLUMN community_enforcement_version smallint,
    ADD CONSTRAINT moderation_community_enforcement_version_valid CHECK (
        community_enforcement_version IS NULL
        OR (community_enforcement_version = 1 AND action = 'COMMUNITY_QUARANTINE'
            AND duration_seconds IS NOT NULL AND duration_seconds IN (86400, 604800)
            AND subject_user_id IS NOT NULL AND strike_delta = 0)
    );
