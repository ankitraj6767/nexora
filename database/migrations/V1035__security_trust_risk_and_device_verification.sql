-- =============================================================================
-- V1035 — Trust & risk scoring, link reputation, new-device verification,
--         two-person approvals (brief §36, §6 "Device verification").
--
-- security_signal, security_trust_override and security_approval were created in
-- V1008 with no Java behind them. This migration gives them the columns the code
-- now needs and adds the three tables that did not exist:
--
--   security_account_risk     the persisted per-account score and trust level
--   security_link_reputation  BLOCKED / SUSPICIOUS / ALLOWED domains
--   auth_device_challenge     the emailed/texted code that verifies a new device
-- =============================================================================

-- -----------------------------------------------------------------------------
-- security_signal: aggregation and triage
--
-- dedupe_key is the SHA-256 (hex) of a producer-supplied aggregation key. A second
-- observation with the same key increments `occurrences` instead of inserting, which
-- is what bounds the table under a flood (a rate limiter refusing ten thousand
-- requests an hour writes one row per bucket per hour, not ten thousand). Hashed
-- because producer keys can contain an address or a login identifier.
-- -----------------------------------------------------------------------------
ALTER TABLE security_signal
    ADD COLUMN dedupe_key   varchar(64)      NULL,
    ADD COLUMN occurrences  integer      NOT NULL DEFAULT 1,
    ADD COLUMN status       varchar(16)  NOT NULL DEFAULT 'OPEN',
    ADD COLUMN triaged_by   uuid             NULL,
    ADD COLUMN triaged_at   timestamptz      NULL,
    ADD COLUMN triage_note  varchar(500)     NULL,
    ADD CONSTRAINT security_signal_status_valid
        CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'DISMISSED')),
    ADD CONSTRAINT security_signal_occurrences_positive CHECK (occurrences >= 1),
    -- A triage outcome is attributed or absent, never half-written.
    ADD CONSTRAINT security_signal_triage_attributed CHECK (
        (status = 'OPEN' AND triaged_by IS NULL AND triaged_at IS NULL)
        OR (status <> 'OPEN' AND triaged_by IS NOT NULL AND triaged_at IS NOT NULL));

CREATE UNIQUE INDEX security_signal_dedupe_unique ON security_signal (dedupe_key)
    WHERE dedupe_key IS NOT NULL;
-- The staff review list: newest first with an id tiebreak for the keyset cursor.
CREATE INDEX security_signal_review_idx ON security_signal (last_seen_at DESC, id DESC);
-- Scoring reads one account's recent signals.
CREATE INDEX security_signal_account_recent_idx ON security_signal (subject_id, last_seen_at DESC)
    WHERE subject_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- security_account_risk: one row per assessed account
--
-- A row with computed_at IS NULL is a placeholder written by the signal sink to say
-- "recompute this account"; readers treat it as no assessment. `stale` is the work
-- queue for RiskRecomputeWorker.
-- -----------------------------------------------------------------------------
CREATE TABLE security_account_risk (
    user_id       uuid         NOT NULL PRIMARY KEY,
    score         smallint     NOT NULL DEFAULT 0,
    trust_level   varchar(4)   NOT NULL DEFAULT 'T1',
    -- The factor list that produced the score, so the review screen can explain a
    -- number rather than just show one. Codes and points only, no content.
    breakdown     jsonb            NULL,
    signal_count  integer      NOT NULL DEFAULT 0,
    stale         boolean      NOT NULL DEFAULT true,
    computed_at   timestamptz      NULL,
    created_at    timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT security_account_risk_score_range CHECK (score BETWEEN 0 AND 100),
    CONSTRAINT security_account_risk_level_valid
        CHECK (trust_level IN ('T0', 'T1', 'T2', 'T3', 'TR'))
);

COMMENT ON TABLE security_account_risk IS
    'Computed account risk (0..100) and trust level. Derived data: recomputable from signals, strikes and '
    'account facts at any time, erased with the account.';

CREATE INDEX security_account_risk_work_idx ON security_account_risk (computed_at NULLS FIRST)
    WHERE stale;
CREATE INDEX security_account_risk_age_idx ON security_account_risk (computed_at);
CREATE INDEX security_account_risk_score_idx ON security_account_risk (score DESC)
    WHERE score >= 40;

-- The override table from V1008 gains the audit-friendly bits it lacked.
ALTER TABLE security_trust_override
    ADD COLUMN previous_level varchar(4) NULL;

-- -----------------------------------------------------------------------------
-- security_link_reputation
--
-- Separate from security_blocklist (IPs, ASNs, devices) because the semantics differ:
-- a network block must expire (≤ 30 days, V1008), whereas a phishing domain may be
-- blocked indefinitely, and a domain has a third verdict — SUSPICIOUS — that allows
-- the write and records a signal.
--
-- `domain` is stored in canonical form (LinkHosts: punycode, lower-case, no www.),
-- so an equality lookup on each parent-domain candidate is the whole match.
-- -----------------------------------------------------------------------------
CREATE TABLE security_link_reputation (
    id          uuid         NOT NULL PRIMARY KEY,
    domain      varchar(253) NOT NULL,
    verdict     varchar(16)  NOT NULL,
    reason      varchar(500) NOT NULL,
    created_by  uuid         NOT NULL,
    created_at  timestamptz  NOT NULL DEFAULT now(),
    updated_at  timestamptz  NOT NULL DEFAULT now(),
    expires_at  timestamptz      NULL,
    CONSTRAINT security_link_reputation_domain_unique UNIQUE (domain),
    CONSTRAINT security_link_reputation_verdict_valid
        CHECK (verdict IN ('BLOCKED', 'SUSPICIOUS', 'ALLOWED')),
    CONSTRAINT security_link_reputation_domain_canonical
        CHECK (domain = lower(domain) AND domain NOT LIKE 'www.%' AND length(domain) >= 3)
);

CREATE INDEX security_link_reputation_list_idx ON security_link_reputation (created_at DESC, id DESC);

-- -----------------------------------------------------------------------------
-- auth_device_challenge: new-device sign-in verification
--
-- The same shape as auth_mfa_challenge (V1012) — a ticket that binds the client that
-- passed the password step — plus the hash of the 6-digit code that was sent. Kept
-- apart from the MFA table because the two are redeemed differently and a ticket of
-- one kind must never be accepted by the other's endpoint.
-- -----------------------------------------------------------------------------
CREATE TABLE auth_device_challenge (
    id               uuid         NOT NULL PRIMARY KEY,
    user_id          uuid         NOT NULL,
    ticket_hash      bytea        NOT NULL,
    code_hash        bytea        NOT NULL,
    channel          varchar(8)   NOT NULL,
    first_factor     varchar(16)  NOT NULL DEFAULT 'pwd',
    reason           varchar(32)  NOT NULL,
    device_id_hash   bytea            NULL,
    platform         varchar(16)      NULL,
    app_version      varchar(20)      NULL,
    ip_address       varchar(45)      NULL,
    user_agent       varchar(500)     NULL,
    attempts         smallint     NOT NULL DEFAULT 0,
    max_attempts     smallint     NOT NULL DEFAULT 5,
    -- How many times the code was re-sent on this ticket. Capped in Java (a resend is a text or a mail).
    resends          smallint     NOT NULL DEFAULT 0,
    created_at       timestamptz  NOT NULL DEFAULT now(),
    expires_at       timestamptz  NOT NULL,
    consumed_at      timestamptz      NULL,
    CONSTRAINT auth_device_challenge_ticket_unique UNIQUE (ticket_hash),
    CONSTRAINT auth_device_challenge_channel_valid CHECK (channel IN ('EMAIL', 'SMS')),
    CONSTRAINT auth_device_challenge_first_factor_valid CHECK (first_factor IN ('pwd', 'sms'))
);

CREATE INDEX auth_device_challenge_user_idx ON auth_device_challenge (user_id, created_at DESC);
CREATE INDEX auth_device_challenge_expiry_idx ON auth_device_challenge (expires_at)
    WHERE consumed_at IS NULL;

-- auth_device has existed since V1002 with a trusted_at column documented as "set after a
-- successful new-device verification" and nothing writing it. verified_via records which
-- channel (EMAIL or SMS) carried the code, the one extra fact an investigation asks for.
ALTER TABLE auth_device
    ADD COLUMN verified_via varchar(8) NULL;

-- -----------------------------------------------------------------------------
-- security_approval: two-person approval requests
--
-- V1008 created the invariant (approver_id IS DISTINCT FROM requester_id) and nothing
-- else. The request payload, a state machine and an attributed decision are added
-- here. `request_id` is the id of the thing being approved (for a role grant, the
-- target account), `scope` the action class (ROLE_GRANT:TRUST_SAFETY_ADMIN).
-- -----------------------------------------------------------------------------
ALTER TABLE security_approval
    ADD COLUMN action         varchar(64)  NOT NULL DEFAULT 'UNKNOWN',
    ADD COLUMN target_user_id uuid             NULL,
    ADD COLUMN payload        jsonb            NULL,
    ADD COLUMN status         varchar(16)  NOT NULL DEFAULT 'PENDING',
    ADD COLUMN decided_at     timestamptz      NULL,
    ADD COLUMN decision_note  varchar(500)     NULL,
    ADD COLUMN executed_at    timestamptz      NULL,
    ADD CONSTRAINT security_approval_status_valid
        CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED')),
    ADD CONSTRAINT security_approval_decision_attributed CHECK (
        status IN ('PENDING', 'EXPIRED')
        OR (decided_at IS NOT NULL AND (status = 'CANCELLED' OR approver_id IS NOT NULL)));

CREATE INDEX security_approval_list_idx ON security_approval (created_at DESC, id DESC);
CREATE INDEX security_approval_open_target_idx ON security_approval (target_user_id, scope)
    WHERE status = 'PENDING';
