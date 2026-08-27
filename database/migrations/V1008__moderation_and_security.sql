-- ============================================================================
-- V1008 - Moderation, enforcement, appeals, and the immutable audit log
--
-- References:
--   docs/moderation/MODERATION_SYSTEM.md (taxonomy, queues, ladder, audit schema)
--   docs/security/THREAT_MODEL.md T-22, T-23
--   docs/security/RBAC_MATRIX.md section 7
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Policy
--
-- The taxonomy, severities and SLAs are DATA, not code. Two reasons: an SLA change
-- during a staffing crunch must not need a deploy, and every decision records the
-- policy_version in force so an appeal can be judged against the policy that
-- applied when the content was posted rather than a later, tighter one.
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_policy (
    version           integer      NOT NULL PRIMARY KEY,
    effective_from    timestamptz  NOT NULL DEFAULT now(),
    effective_to      timestamptz      NULL,
    -- The full taxonomy: reason -> {severity, slaMinutes, autoAction, escalation, ruleText key}.
    taxonomy          jsonb        NOT NULL,
    -- Triage signal weights. Changing one requires a before/after distribution report.
    triage_weights    jsonb        NOT NULL,
    changed_by        uuid             NULL,
    change_note       varchar(1000)    NULL,
    created_at        timestamptz  NOT NULL DEFAULT now()
);

COMMENT ON TABLE moderation_policy IS
    'Versioned policy. An appeal is judged against the version in force when the content was posted, '
    'so a tightening is never applied retroactively.';

-- ---------------------------------------------------------------------------
-- Queues
--
-- Configurable so that adding a queue (a new market, a new language rota) is an
-- operational change rather than a release.
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_queue (
    name           varchar(48)  NOT NULL PRIMARY KEY,
    allowed_roles  varchar(32)[] NOT NULL,
    minimum_role   varchar(32)  NOT NULL,
    sla_minutes    integer      NOT NULL,
    -- Oldest-first for the low-severity tail so it never starves; priority-first for
    -- everything else.
    ordering       varchar(24)  NOT NULL DEFAULT 'PRIORITY_FIRST',
    review_rate_ceiling_per_hour smallint NOT NULL DEFAULT 60,
    is_graphic     boolean      NOT NULL DEFAULT false,
    is_active      boolean      NOT NULL DEFAULT true,

    CONSTRAINT moderation_queue_ordering_valid
        CHECK (ordering IN ('PRIORITY_FIRST', 'OLDEST_FIRST'))
);

INSERT INTO moderation_queue
    (name, allowed_roles, minimum_role, sla_minutes, ordering, review_rate_ceiling_per_hour, is_graphic)
VALUES
    ('SEV_CRITICAL', '{SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'SENIOR_MODERATOR', 15, 'PRIORITY_FIRST', 10, true),
    ('MINOR_SAFETY', '{SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'SENIOR_MODERATOR', 60, 'PRIORITY_FIRST', 15, true),
    ('SEV_HIGH', '{MODERATOR,SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'MODERATOR', 120, 'PRIORITY_FIRST', 30, false),
    ('SEV_STANDARD', '{MODERATOR,SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'MODERATOR', 720, 'PRIORITY_FIRST', 60, false),
    ('SEV_LOW', '{MODERATOR,SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'MODERATOR', 2880, 'OLDEST_FIRST', 150, false),
    ('COMMUNITY_ESCALATION', '{MODERATOR,SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'MODERATOR', 10080, 'OLDEST_FIRST', 60, false),
    ('ACCOUNT_SECURITY', '{MODERATOR,SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'MODERATOR', 120, 'PRIORITY_FIRST', 40, false),
    ('LEGAL_ORDERS', '{TRUST_SAFETY_ADMIN}', 'TRUST_SAFETY_ADMIN', 2880, 'OLDEST_FIRST', 20, false),
    ('IP_LEGAL', '{SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'SENIOR_MODERATOR', 2880, 'OLDEST_FIRST', 40, false),
    ('LOW_CREDIBILITY', '{MODERATOR,SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'MODERATOR', 10080, 'OLDEST_FIRST', 150, false),
    ('APPEALS', '{MODERATOR,SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'MODERATOR', 10080, 'PRIORITY_FIRST', 25, false),
    ('QUALITY_SAMPLE', '{SENIOR_MODERATOR,TRUST_SAFETY_ADMIN}', 'SENIOR_MODERATOR', 20160, 'OLDEST_FIRST', 40, false);

-- ---------------------------------------------------------------------------
-- Cases
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_case (
    id                       uuid         NOT NULL PRIMARY KEY,
    reason                   varchar(48)  NOT NULL,
    severity                 smallint     NOT NULL,
    queue_name               varchar(48)  NOT NULL REFERENCES moderation_queue(name),
    priority_score           smallint     NOT NULL DEFAULT 0,
    -- IMMEDIATE for child safety and terrorism: the case bypasses queue ordering
    -- entirely, pages the on-call within 60 seconds, and triage scoring is SKIPPED so
    -- that no score can lower its priority.
    escalation_flag          varchar(16)  NOT NULL DEFAULT 'NONE',
    status                   varchar(16)  NOT NULL DEFAULT 'OPEN',

    subject_user_id          uuid             NULL,
    target_type              varchar(24)      NULL,
    target_id                uuid             NULL,
    community_id             uuid             NULL,

    distinct_reporters       integer      NOT NULL DEFAULT 1,
    source_type              varchar(24)  NOT NULL DEFAULT 'USER_REPORT',
    reported_conversation_id uuid             NULL,
    evidence_from            timestamptz      NULL,
    evidence_to              timestamptz      NULL,

    assignee_id              uuid             NULL,
    locked_at                timestamptz      NULL,
    lock_expires_at          timestamptz      NULL,
    -- Presented with a decision so a reviewer whose lock expired cannot submit a
    -- decision based on a stale read.
    lock_token               uuid             NULL,

    sla_deadline             timestamptz  NOT NULL,
    minimum_role             varchar(32)  NOT NULL DEFAULT 'MODERATOR',
    policy_version           integer          NULL REFERENCES moderation_policy(version),

    created_at               timestamptz  NOT NULL DEFAULT now(),
    decided_at               timestamptz      NULL,
    closed_at                timestamptz      NULL,

    CONSTRAINT moderation_case_severity_range CHECK (severity BETWEEN 1 AND 5),
    CONSTRAINT moderation_case_priority_range CHECK (priority_score BETWEEN 0 AND 100),
    CONSTRAINT moderation_case_escalation_valid
        CHECK (escalation_flag IN ('NONE', 'IMMEDIATE')),
    CONSTRAINT moderation_case_status_valid CHECK (status IN (
        'OPEN', 'IN_REVIEW', 'DECIDED', 'CLOSED', 'REOPENED'
    )),
    CONSTRAINT moderation_case_source_valid CHECK (source_type IN (
        'USER_REPORT', 'SYSTEM_DETECTOR', 'COMMUNITY_ESCALATION', 'STAFF_RAISED', 'LEGAL_NOTICE'
    )),
    CONSTRAINT moderation_case_lock_consistency CHECK (
        (assignee_id IS NULL AND lock_expires_at IS NULL AND lock_token IS NULL)
        OR (assignee_id IS NOT NULL AND lock_expires_at IS NOT NULL AND lock_token IS NOT NULL)
    ),
    -- A DM evidence window only exists for a conversation report.
    CONSTRAINT moderation_case_evidence_window CHECK (
        (reported_conversation_id IS NULL)
        OR (evidence_from IS NOT NULL AND evidence_to IS NOT NULL AND evidence_to > evidence_from)
    )
);

COMMENT ON COLUMN moderation_case.lock_token IS
    'Must be presented with a decision. A stale token returns 409 CASE_LOCKED, so a reviewer whose '
    'lock expired cannot decide from a stale read.';

-- THE claim index. The FOR UPDATE SKIP LOCKED claim query must be an index scan, or
-- two moderators racing for the next case turns into a table scan under lock.
CREATE INDEX moderation_case_claim_idx
    ON moderation_case (queue_name, escalation_flag DESC, priority_score DESC,
                        sla_deadline ASC, created_at ASC)
    WHERE status IN ('OPEN', 'REOPENED');

CREATE INDEX moderation_case_assignee_idx ON moderation_case (assignee_id)
    WHERE status = 'IN_REVIEW';
-- Stale-lock reaper, runs every minute.
CREATE INDEX moderation_case_stale_lock_idx ON moderation_case (lock_expires_at)
    WHERE status = 'IN_REVIEW';
CREATE INDEX moderation_case_subject_idx ON moderation_case (subject_user_id, created_at DESC);
CREATE INDEX moderation_case_target_idx ON moderation_case (target_type, target_id);
-- SLA attainment reporting.
CREATE INDEX moderation_case_sla_idx ON moderation_case (queue_name, sla_deadline)
    WHERE status IN ('OPEN', 'IN_REVIEW');

-- ---------------------------------------------------------------------------
-- Reports
--
-- Several reports join one case. distinct_reporters on the case counts REPORTERS,
-- not reports: one person reporting ten times must not inflate priority.
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_report (
    id                uuid         NOT NULL PRIMARY KEY,
    case_id           uuid         NOT NULL REFERENCES moderation_case(id) ON DELETE CASCADE,
    reporter_id       uuid         NOT NULL,
    reason            varchar(48)  NOT NULL,
    target_type       varchar(24)  NOT NULL,
    target_id         uuid         NOT NULL,
    target_user_id    uuid             NULL,
    detail            varchar(2000)    NULL,
    anchor_message_id uuid             NULL,
    also_blocked      boolean      NOT NULL DEFAULT false,
    source_surface    varchar(48)      NULL,
    withdrawn_at      timestamptz      NULL,
    created_at        timestamptz  NOT NULL DEFAULT now(),

    -- One report per reporter per target. A second attempt returns ALREADY_REPORTED
    -- rather than creating noise.
    CONSTRAINT moderation_report_unique UNIQUE (reporter_id, target_type, target_id),
    CONSTRAINT moderation_report_no_self CHECK (reporter_id <> target_user_id
                                                OR target_user_id IS NULL)
);

CREATE INDEX moderation_report_case_idx ON moderation_report (case_id);
CREATE INDEX moderation_report_reporter_idx ON moderation_report (reporter_id, created_at DESC);
CREATE INDEX moderation_report_target_idx ON moderation_report (target_type, target_id);

-- ---------------------------------------------------------------------------
-- Evidence snapshots
--
-- Taken at case creation, because content can be edited or deleted between report
-- and review. Deleting content does NOT close the case: an author cannot delete
-- their way out of a strike. Subsequent edits create additional snapshots, so
-- "they changed it after being reported" is visible.
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_case_evidence (
    id           uuid         NOT NULL PRIMARY KEY,
    case_id      uuid         NOT NULL REFERENCES moderation_case(id) ON DELETE CASCADE,
    kind         varchar(24)  NOT NULL,
    content_type varchar(24)      NULL,
    content_id   uuid             NULL,
    -- Immutable copy of body, entities, audience and media references at capture time.
    snapshot     jsonb        NOT NULL,
    captured_at  timestamptz  NOT NULL DEFAULT now(),
    -- Set when the underlying content changed after capture.
    supersedes_id uuid            NULL,
    legal_hold   boolean      NOT NULL DEFAULT false,

    CONSTRAINT moderation_case_evidence_kind_valid CHECK (kind IN (
        'CONTENT_SNAPSHOT', 'MESSAGE_WINDOW', 'ACCOUNT_METADATA',
        'INTERACTION_HISTORY', 'MEDIA_REFERENCE', 'LEGAL_DOCUMENT'
    ))
);

COMMENT ON COLUMN moderation_case_evidence.legal_hold IS
    'Suspends the normal reaper. Set for severity-5 categories and law-enforcement referrals, where '
    'evidence must be preserved BEFORE any content removal so removal cannot destroy the record.';

CREATE INDEX moderation_case_evidence_case_idx
    ON moderation_case_evidence (case_id, captured_at);
CREATE INDEX moderation_case_evidence_reaper_idx
    ON moderation_case_evidence (captured_at) WHERE NOT legal_hold;

-- ---------------------------------------------------------------------------
-- Decisions
--
-- Append-only. A correction is a NEW row referencing supersedes_decision_id, and a
-- reversal marks the original rather than deleting it - the audit trail never loses
-- the fact that we made a mistake (MODERATION_SYSTEM.md section 7.1).
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_decision (
    id                     uuid         NOT NULL PRIMARY KEY,
    case_id                uuid         NOT NULL REFERENCES moderation_case(id) ON DELETE CASCADE,
    decided_by             uuid         NOT NULL,
    action                 varchar(48)  NOT NULL,
    policy_version         integer      NOT NULL REFERENCES moderation_policy(version),
    -- The SPECIFIC rule, not a category. A decision citing only "violates our
    -- guidelines" is not a valid decision.
    policy_rule            varchar(120) NOT NULL,
    rationale              varchar(2000)    NULL,
    duration_seconds       integer          NULL,
    strike_delta           smallint     NOT NULL DEFAULT 0,
    subject_user_id        uuid             NULL,
    content_refs           jsonb            NULL,
    supersedes_decision_id uuid             NULL REFERENCES moderation_decision(id),
    reversed_at            timestamptz      NULL,
    reversed_by_appeal_id  uuid             NULL,
    confirmed_by           uuid             NULL,
    confirmed_at           timestamptz      NULL,
    created_at             timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT moderation_decision_action_valid CHECK (action IN (
        'NO_ACTION', 'EDUCATIONAL_NOTICE', 'CONTENT_LABEL_SENSITIVE',
        'CONTENT_LABEL_AGE_RESTRICTED', 'CONTENT_REACH_LIMIT', 'CONTENT_REMOVAL',
        'WARNING', 'FEATURE_RESTRICTION', 'TEMPORARY_SUSPENSION', 'PERMANENT_BAN',
        'CLUSTER_ENFORCEMENT', 'COMMUNITY_QUARANTINE', 'COMMUNITY_REMOVAL',
        'GEO_RESTRICTION', 'LAW_ENFORCEMENT_REFERRAL'
    )),
    CONSTRAINT moderation_decision_strike_delta_range CHECK (strike_delta BETWEEN -4 AND 4)
);

COMMENT ON COLUMN moderation_decision.policy_rule IS
    'The specific rule cited. Required - the decision form will not submit without it.';
COMMENT ON COLUMN moderation_decision.confirmed_by IS
    'TRUST_SAFETY_ADMIN confirmation, required within 4h for child-safety and terrorism decisions '
    'whatever the outcome - a wrong NO_ACTION there is as serious as a wrong removal.';

CREATE INDEX moderation_decision_case_idx ON moderation_decision (case_id, created_at DESC);
CREATE INDEX moderation_decision_decider_idx ON moderation_decision (decided_by, created_at DESC);
CREATE INDEX moderation_decision_subject_idx
    ON moderation_decision (subject_user_id, created_at DESC);
-- Reversal-rate metric, published in the transparency report.
CREATE INDEX moderation_decision_reversed_idx ON moderation_decision (reversed_at)
    WHERE reversed_at IS NOT NULL;
-- Severity-5 decisions awaiting confirmation.
CREATE INDEX moderation_decision_unconfirmed_idx ON moderation_decision (created_at)
    WHERE confirmed_at IS NULL;

-- ---------------------------------------------------------------------------
-- Appeals
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_appeal (
    id                uuid         NOT NULL PRIMARY KEY,
    decision_id       uuid         NOT NULL REFERENCES moderation_decision(id) ON DELETE CASCADE,
    appellant_id      uuid         NOT NULL,
    statement         varchar(2000)    NULL,
    structured_reason varchar(48)      NULL,
    evidence_refs     jsonb            NULL,
    status            varchar(16)  NOT NULL DEFAULT 'RECEIVED',
    assignee_id       uuid             NULL,
    decided_by        uuid             NULL,
    outcome           varchar(16)      NULL,
    outcome_note      varchar(2000)    NULL,
    sla_deadline      timestamptz  NOT NULL,
    created_at        timestamptz  NOT NULL DEFAULT now(),
    decided_at        timestamptz      NULL,

    -- One appeal per decision. A second requires appeals:appeal:reopen and genuinely
    -- new information.
    CONSTRAINT moderation_appeal_decision_unique UNIQUE (decision_id),
    CONSTRAINT moderation_appeal_status_valid
        CHECK (status IN ('RECEIVED', 'IN_REVIEW', 'DECIDED')),
    CONSTRAINT moderation_appeal_outcome_valid CHECK (outcome IS NULL OR outcome IN (
        'UPHELD', 'OVERTURNED', 'MODIFIED', 'INVALID'
    )),
    -- The invariant that makes appeals meaningful.
    CONSTRAINT moderation_appeal_not_original_decider CHECK (decided_by IS DISTINCT FROM appellant_id)
);

COMMENT ON TABLE moderation_appeal IS
    'Never reviewed by the original decider or their management chain (NotOriginalDecider). An appeal '
    'can never increase a penalty - otherwise appealing would be risky, and a risky appeal is not a '
    'right.';

CREATE INDEX moderation_appeal_appellant_idx ON moderation_appeal (appellant_id, created_at DESC);
CREATE INDEX moderation_appeal_queue_idx ON moderation_appeal (status, sla_deadline)
    WHERE status IN ('RECEIVED', 'IN_REVIEW');
CREATE INDEX moderation_appeal_assignee_idx ON moderation_appeal (assignee_id)
    WHERE status = 'IN_REVIEW';

-- ---------------------------------------------------------------------------
-- Strikes
--
-- Weighted and decaying. effectiveWeight is COMPUTED from issued_at and severity
-- rather than stored, so a missed decay job cannot cause drift; the state column is
-- materialised only for query performance and metrics.
--
-- Thresholds RECOMMEND, they never decide. No account is penalised by crossing one:
-- a human reviewer must still open a case and choose an action.
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_strike (
    id          uuid        NOT NULL PRIMARY KEY,
    user_id     uuid        NOT NULL,
    decision_id uuid            NULL REFERENCES moderation_decision(id) ON DELETE SET NULL,
    severity    smallint    NOT NULL,
    weight      smallint    NOT NULL,
    issued_at   timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    state       varchar(16) NOT NULL DEFAULT 'ACTIVE',
    -- EXPUNGED on a successful appeal: removed from the count AND from the account's
    -- visible history, not merely expired early.
    expunged_at timestamptz     NULL,
    adjusted_by uuid            NULL,
    adjust_note varchar(500)    NULL,

    CONSTRAINT moderation_strike_severity_range CHECK (severity BETWEEN 1 AND 5),
    CONSTRAINT moderation_strike_weight_range CHECK (weight BETWEEN 0 AND 4),
    CONSTRAINT moderation_strike_state_valid
        CHECK (state IN ('ACTIVE', 'EXPIRED', 'EXPUNGED'))
);

CREATE INDEX moderation_strike_user_active_idx ON moderation_strike (user_id)
    WHERE state = 'ACTIVE';
CREATE INDEX moderation_strike_expiry_idx ON moderation_strike (expires_at)
    WHERE state = 'ACTIVE';

-- ---------------------------------------------------------------------------
-- Restrictions
--
-- Capability-scoped: a comment restriction does not stop posting, and a message
-- restriction does not stop reading. Durations are absolute timestamps, and
-- RestrictionExpiryWorker lifts them within 60 seconds of expiry.
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_restriction (
    id          uuid        NOT NULL PRIMARY KEY,
    user_id     uuid        NOT NULL,
    capability  varchar(32) NOT NULL,
    decision_id uuid            NULL REFERENCES moderation_decision(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz     NULL,
    lifted_at   timestamptz     NULL,
    lifted_by   uuid            NULL,

    CONSTRAINT moderation_restriction_capability_valid CHECK (capability IN (
        'POST', 'COMMENT', 'MESSAGE', 'FOLLOW', 'COMMUNITY_CREATE', 'STORY', 'REACT', 'REPORT'
    ))
);

CREATE INDEX moderation_restriction_active_idx
    ON moderation_restriction (user_id, capability)
    WHERE lifted_at IS NULL;
CREATE INDEX moderation_restriction_expiry_idx ON moderation_restriction (expires_at)
    WHERE lifted_at IS NULL AND expires_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Enforcement records (account-level state)
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_enforcement (
    id           uuid         NOT NULL PRIMARY KEY,
    user_id      uuid         NOT NULL,
    decision_id  uuid             NULL REFERENCES moderation_decision(id) ON DELETE SET NULL,
    action       varchar(48)  NOT NULL,
    reason       varchar(48)  NOT NULL,
    policy_rule  varchar(120) NOT NULL,
    -- Absolute, not "24 hours from now-ish". The notice shows the user's local time.
    expires_at   timestamptz      NULL,
    notice_sent_at timestamptz    NULL,
    appealable   boolean      NOT NULL DEFAULT true,
    reversed_at  timestamptz      NULL,
    created_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX moderation_enforcement_user_idx ON moderation_enforcement (user_id, created_at DESC);
CREATE INDEX moderation_enforcement_expiry_idx ON moderation_enforcement (expires_at)
    WHERE expires_at IS NOT NULL AND reversed_at IS NULL;

-- ---------------------------------------------------------------------------
-- Safety labels
--
-- Applied to content. Read by the visibility evaluator's final step.
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_safety_label (
    id              uuid         NOT NULL PRIMARY KEY,
    content_type    varchar(24)  NOT NULL,
    content_id      uuid         NOT NULL,
    label_type      varchar(24)  NOT NULL,
    blocked_regions varchar(2)[]        NULL,
    reason          varchar(200)     NULL,
    case_id         uuid             NULL REFERENCES moderation_case(id) ON DELETE SET NULL,
    applied_by      uuid             NULL,
    applied_at      timestamptz  NOT NULL DEFAULT now(),
    removed_at      timestamptz      NULL,
    removed_by      uuid             NULL,

    CONSTRAINT moderation_safety_label_type_valid CHECK (label_type IN (
        'SENSITIVE', 'AGE_RESTRICTED', 'GEO_BLOCKED', 'REMOVED', 'PENDING_REVIEW'
    ))
);

COMMENT ON COLUMN moderation_safety_label.label_type IS
    'PENDING_REVIEW is containment while a human looks, not a decision. Applied automatically for '
    'immediate-escalation categories.';

CREATE UNIQUE INDEX moderation_safety_label_active_unique
    ON moderation_safety_label (content_type, content_id)
    WHERE removed_at IS NULL;
CREATE INDEX moderation_safety_label_case_idx ON moderation_safety_label (case_id);

-- ---------------------------------------------------------------------------
-- Reviewer wellbeing
--
-- Opt-outs are honoured in the SQL claim predicate itself, so an opted-out reviewer
-- never SEES the case - not even a redacted title. They require no justification and
-- no manager approval, and they are explicitly not a performance signal
-- (MODERATION_SYSTEM.md section 6.5).
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_wellbeing_optout (
    user_id    uuid        NOT NULL,
    category   varchar(48) NOT NULL,
    expires_at timestamptz     NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT moderation_wellbeing_optout_pkey PRIMARY KEY (user_id, category)
);

COMMENT ON TABLE moderation_wellbeing_optout IS
    'Honoured in the case-claim predicate. Never surfaced to managers as a performance signal - only '
    'aggregated as a staffing input.';

CREATE TABLE moderation_exposure_ledger (
    user_id      uuid     NOT NULL,
    exposure_date date    NOT NULL,
    reveal_count integer  NOT NULL DEFAULT 0,
    graphic_minutes integer NOT NULL DEFAULT 0,
    break_minutes integer NOT NULL DEFAULT 0,

    CONSTRAINT moderation_exposure_ledger_pkey PRIMARY KEY (user_id, exposure_date)
);

COMMENT ON TABLE moderation_exposure_ledger IS
    'Per-reviewer graphic exposure. Above 150 reveals/day the tool stops serving graphic queues for 24h '
    'and notifies the lead to redistribute - not to escalate to the reviewer.';

CREATE TABLE moderation_conflict (
    case_id    uuid        NOT NULL REFERENCES moderation_case(id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL,
    reason     varchar(48) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT moderation_conflict_pkey PRIMARY KEY (case_id, user_id),
    CONSTRAINT moderation_conflict_reason_valid CHECK (reason IN (
        'SELF_AS_SUBJECT', 'DECLARED_RELATIONSHIP', 'PRIOR_DECISION', 'MANUAL_RECUSAL'
    ))
);

COMMENT ON COLUMN moderation_conflict.reason IS
    'MANUAL_RECUSAL requires no explanation and is not a performance signal. One click, no questions.';

-- ---------------------------------------------------------------------------
-- Known-bad hashes
--
-- Internally curated ONLY, from content we ourselves confirmed and removed at
-- severity 5. Byte-exact SHA-256: a single re-encode defeats it. We are honest
-- about that limitation rather than describing it as detection
-- (MODERATION_SYSTEM.md section 10.1).
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_known_bad_hash (
    sha256      bytea       NOT NULL PRIMARY KEY,
    category    varchar(48) NOT NULL,
    added_by    uuid        NOT NULL,
    approved_by uuid        NOT NULL,
    source_case_id uuid         NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),

    -- Two-person rule: adding a hash blocks content platform-wide, so one person
    -- cannot do it alone.
    CONSTRAINT moderation_known_bad_hash_two_person CHECK (added_by <> approved_by)
);

COMMENT ON TABLE moderation_known_bad_hash IS
    'Byte-exact SHA-256 only, internally curated. NOT perceptual matching, and NOT an external '
    'industry hash list - see MODERATION_SYSTEM.md section 1.3.';

-- ---------------------------------------------------------------------------
-- Quality sampling and SLA rollups
-- ---------------------------------------------------------------------------

CREATE TABLE moderation_quality_sample (
    id              uuid        NOT NULL PRIMARY KEY,
    case_id         uuid        NOT NULL REFERENCES moderation_case(id) ON DELETE CASCADE,
    original_decision_id uuid   NOT NULL REFERENCES moderation_decision(id) ON DELETE CASCADE,
    reviewer_a_id   uuid        NOT NULL,
    reviewer_b_id   uuid            NULL,
    action_a        varchar(48) NOT NULL,
    action_b        varchar(48)     NULL,
    agreed          boolean         NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    completed_at    timestamptz     NULL
);

COMMENT ON TABLE moderation_quality_sample IS
    'Blind double-review of a 3% sample plus 100% of overturned cases. Low agreement means the POLICY '
    'is ambiguous, not that reviewers are bad.';

CREATE INDEX moderation_quality_sample_pending_idx ON moderation_quality_sample (created_at)
    WHERE completed_at IS NULL;

CREATE TABLE moderation_sla_daily (
    metric_date       date        NOT NULL,
    queue_name        varchar(48) NOT NULL,
    cases_created     integer     NOT NULL DEFAULT 0,
    cases_decided     integer     NOT NULL DEFAULT 0,
    within_sla        integer     NOT NULL DEFAULT 0,
    p50_minutes       integer         NULL,
    p95_minutes       integer         NULL,
    oldest_open_minutes integer       NULL,

    CONSTRAINT moderation_sla_daily_pkey PRIMARY KEY (metric_date, queue_name)
);

COMMENT ON TABLE moderation_sla_daily IS
    'Nightly rollup. The transparency report and the internal dashboard read this same table, so they '
    'cannot disagree.';

-- ============================================================================
-- security_audit_event - append-only, hash-chained
--
-- Four independent protections, because one is not enough:
--   1. Grants          - the app role gets INSERT and SELECT only.
--   2. Trigger         - BEFORE UPDATE OR DELETE always raises.
--   3. Hash chain      - prev_hash / row_hash per shard; editing any row breaks the
--                        chain from that point forward.
--   4. Off-account archive - hourly sealed batches to S3 Object Lock in a separate
--                        AWS account (compliance mode, 400 days), which not even
--                        the account root can delete early.
--
-- Sharded by hash(actor_id) % 16 so concurrent inserts do not contend on one chain
-- head, while each shard stays strictly ordered. Sharding is also what lets the
-- table be partitioned without breaking the chain.
--
-- References: docs/moderation/MODERATION_SYSTEM.md section 12, THREAT_MODEL.md T-23
-- ============================================================================

CREATE TABLE security_audit_event (
    id              uuid        NOT NULL,
    occurred_at     timestamptz NOT NULL DEFAULT now(),
    shard_key       smallint    NOT NULL,
    sequence_no     bigint      NOT NULL,

    actor_id        uuid        NOT NULL,
    actor_roles     varchar(32)[] NOT NULL,
    actor_type      varchar(16) NOT NULL,
    session_id      uuid            NULL,
    break_glass_id  uuid            NULL,
    source_ip       varchar(45)            NULL,
    user_agent      varchar(500)    NULL,
    request_id      varchar(64)  NOT NULL,
    correlation_id  varchar(64)     NULL,

    action          varchar(120) NOT NULL,
    outcome         varchar(16)  NOT NULL,
    denial_reason   varchar(120)    NULL,

    target_type     varchar(32)     NULL,
    target_id       uuid            NULL,
    target_user_id  uuid            NULL,
    case_id         uuid            NULL,
    -- The exact fields read. This is what makes "who looked at whom, and at what"
    -- answerable rather than approximate.
    fields_accessed text[]          NULL,
    record_count    integer         NULL,
    evidence_from   timestamptz     NULL,
    evidence_to     timestamptz     NULL,

    justification   varchar(500)    NULL,
    approver_id     uuid            NULL,
    policy_version  integer         NULL,
    before_state    jsonb           NULL,
    after_state     jsonb           NULL,

    prev_hash       bytea       NOT NULL,
    row_hash        bytea       NOT NULL,
    schema_version  integer     NOT NULL DEFAULT 1,

    CONSTRAINT security_audit_event_pkey PRIMARY KEY (id, occurred_at),
    CONSTRAINT security_audit_event_shard_range CHECK (shard_key >= 0 AND shard_key < 16),
    CONSTRAINT security_audit_event_actor_type_valid
        CHECK (actor_type IN ('USER', 'STAFF', 'SERVICE', 'SYSTEM')),
    CONSTRAINT security_audit_event_outcome_valid
        CHECK (outcome IN ('ALLOWED', 'DENIED', 'FAILED'))
) PARTITION BY RANGE (occurred_at);

COMMENT ON TABLE security_audit_event IS
    'Append-only, hash-chained audit log. UPDATE and DELETE are impossible by grant AND by trigger. '
    'Reads of this table are themselves audited.';
COMMENT ON COLUMN security_audit_event.before_state IS
    'Redacted through platform.logging.Redactor before storage.';
COMMENT ON COLUMN security_audit_event.row_hash IS
    'sha256(canonical(columns) || prev_hash). Breaking any row breaks its shard chain from that point.';

CREATE UNIQUE INDEX security_audit_event_sequence_unique
    ON security_audit_event (shard_key, sequence_no, occurred_at);
CREATE INDEX security_audit_event_actor_idx ON security_audit_event (actor_id, occurred_at DESC);
-- "Who looked at whom" - the insider-abuse query.
CREATE INDEX security_audit_event_target_user_idx
    ON security_audit_event (target_user_id, occurred_at DESC)
    WHERE target_user_id IS NOT NULL;
CREATE INDEX security_audit_event_case_idx ON security_audit_event (case_id)
    WHERE case_id IS NOT NULL;
CREATE INDEX security_audit_event_action_idx ON security_audit_event (action, occurred_at DESC);
-- Privileged reads with no case attached: the weekly review queue.
CREATE INDEX security_audit_event_no_case_idx ON security_audit_event (occurred_at DESC)
    WHERE case_id IS NULL AND target_user_id IS NOT NULL;

DO $$
DECLARE
    offset_months integer;
BEGIN
    FOR offset_months IN -1..3 LOOP
        PERFORM nexora_ensure_month_partition(
            'security_audit_event',
            (date_trunc('month', now()) + (offset_months || ' month')::interval)::date
        );
    END LOOP;
END;
$$;

-- Protection layer 2. Layer 1 (grants) is applied in V1012 where roles are set up,
-- because a grant needs the role to exist.
CREATE TRIGGER security_audit_event_append_only
    BEFORE UPDATE OR DELETE ON security_audit_event
    FOR EACH ROW EXECUTE FUNCTION nexora_forbid_mutation();

-- ---------------------------------------------------------------------------
-- Two-person approvals
-- ---------------------------------------------------------------------------

CREATE TABLE security_approval (
    id           uuid         NOT NULL PRIMARY KEY,
    request_id   uuid         NOT NULL,
    scope        varchar(120) NOT NULL,
    requester_id uuid         NOT NULL,
    approver_id  uuid             NULL,
    granted_at   timestamptz      NULL,
    expires_at   timestamptz  NOT NULL,
    justification varchar(500)    NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),

    -- The invariant that makes a two-person rule mean anything.
    CONSTRAINT security_approval_distinct_actor CHECK (approver_id IS DISTINCT FROM requester_id)
);

CREATE INDEX security_approval_request_idx ON security_approval (request_id, scope);
CREATE INDEX security_approval_pending_idx ON security_approval (expires_at)
    WHERE granted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Risk signals, trust levels, blocklists, watchlist, alerts
-- ---------------------------------------------------------------------------

CREATE TABLE security_signal (
    id           uuid         NOT NULL PRIMARY KEY,
    signal_type  varchar(48)  NOT NULL,
    subject_type varchar(24)  NOT NULL,
    subject_id   uuid             NULL,
    subject_hash bytea            NULL,
    score        real         NOT NULL DEFAULT 0,
    detector     varchar(64)  NOT NULL,
    detail       jsonb            NULL,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz  NOT NULL DEFAULT now(),
    expires_at   timestamptz      NULL,

    CONSTRAINT security_signal_score_range CHECK (score >= 0 AND score <= 1)
);

COMMENT ON TABLE security_signal IS
    'Abuse-prevention signals. Retained 180 days; unlinked from the account on deletion and kept as a '
    'pseudonymous signal for the remainder (PRIVACY_MODEL.md section 5).';

CREATE INDEX security_signal_subject_idx ON security_signal (subject_type, subject_id)
    WHERE subject_id IS NOT NULL;
CREATE INDEX security_signal_hash_idx ON security_signal (subject_hash)
    WHERE subject_hash IS NOT NULL;
CREATE INDEX security_signal_type_recent_idx ON security_signal (signal_type, last_seen_at DESC);
CREATE INDEX security_signal_expiry_idx ON security_signal (expires_at)
    WHERE expires_at IS NOT NULL;

CREATE TABLE security_trust_override (
    user_id     uuid        NOT NULL PRIMARY KEY,
    trust_level varchar(4)  NOT NULL,
    reason      varchar(500) NOT NULL,
    set_by      uuid        NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    -- Mandatory. An open-ended override is indistinguishable from a permanent
    -- exception nobody remembers making.
    expires_at  timestamptz NOT NULL,

    CONSTRAINT security_trust_override_level_valid
        CHECK (trust_level IN ('T0', 'T1', 'T2', 'T3', 'TR'))
);

CREATE INDEX security_trust_override_expiry_idx ON security_trust_override (expires_at);

CREATE TABLE security_blocklist (
    id          uuid         NOT NULL PRIMARY KEY,
    signal_type varchar(24)  NOT NULL,
    -- Device ids are hashed; IPs and ASNs are stored as given because an operator
    -- must be able to read and remove them.
    value       varchar(255) NOT NULL,
    value_hash  bytea            NULL,
    reason      varchar(500) NOT NULL,
    added_by    uuid         NOT NULL,
    created_at  timestamptz  NOT NULL DEFAULT now(),
    expires_at  timestamptz  NOT NULL,

    CONSTRAINT security_blocklist_unique UNIQUE (signal_type, value),
    CONSTRAINT security_blocklist_signal_valid
        CHECK (signal_type IN ('IP', 'IP_SUBNET', 'ASN', 'DEVICE_ID', 'EMAIL_DOMAIN', 'PHONE_RANGE'))
);

COMMENT ON COLUMN security_blocklist.expires_at IS
    'Mandatory, max 30 days. A permanent network block collects false positives nobody revisits.';

-- expires_at is part of the index rather than a WHERE predicate: an index predicate
-- must be IMMUTABLE, and now() is not. The lookup filters on expires_at at query
-- time and still gets an index-only scan.
CREATE INDEX security_blocklist_active_idx
    ON security_blocklist (signal_type, value, expires_at);

CREATE TABLE security_sensitive_account (
    user_id    uuid         NOT NULL PRIMARY KEY,
    reason     varchar(200) NOT NULL,
    added_by   uuid         NOT NULL,
    created_at timestamptz  NOT NULL DEFAULT now()
);

COMMENT ON TABLE security_sensitive_account IS
    'Watchlist. ANY staff read of one of these accounts pages Security in real time.';

CREATE TABLE security_alert (
    id           uuid         NOT NULL PRIMARY KEY,
    alert_type   varchar(64)  NOT NULL,
    severity     varchar(16)  NOT NULL,
    subject_type varchar(24)      NULL,
    subject_id   uuid             NULL,
    detail       jsonb            NULL,
    status       varchar(16)  NOT NULL DEFAULT 'OPEN',
    triaged_by   uuid             NULL,
    triaged_at   timestamptz      NULL,
    resolution   varchar(500)     NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT security_alert_severity_valid
        CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
    CONSTRAINT security_alert_status_valid
        CHECK (status IN ('OPEN', 'TRIAGED', 'RESOLVED', 'FALSE_POSITIVE'))
);

CREATE INDEX security_alert_open_idx ON security_alert (severity, created_at DESC)
    WHERE status = 'OPEN';
