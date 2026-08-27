-- V1012 - Pending multi-factor login challenges
--
-- When an account with a confirmed second factor presents a correct password, the
-- password step has succeeded but the login has not. That intermediate state needs
-- somewhere to live.
--
-- It lives in PostgreSQL, not Redis. Redis is never a source of truth in Nexora,
-- with exactly two documented exceptions - presence and rate-limit counters
-- (docs/architecture/adr/0003-redis-is-not-a-source-of-truth.md). A login ticket is
-- a security decision: if it evaporated on a cache restart, every half-completed
-- login would fail; if it survived a rollback, a failed password check could still
-- yield a usable ticket. Neither is acceptable, so it is a table.
--
-- The row carries the client context captured at the password step. The session
-- opened after the second factor is bound to that same context, so a ticket
-- intercepted and replayed from a different device does not produce a session.
--
-- References:
--   docs/security/THREAT_MODEL.md T-01, T-03
--   docs/security/RBAC_MATRIX.md section 2 (staff MFA requirement)
-- ============================================================================

CREATE TABLE auth_mfa_challenge (
    id               uuid         NOT NULL PRIMARY KEY,
    user_id          uuid         NOT NULL,

    -- sha256 of the opaque ticket handed to the client. The ticket itself is never
    -- stored, so a database read does not yield a usable half-authenticated login.
    ticket_hash      bytea        NOT NULL,

    -- Captured at the password step and compared at the second-factor step.
    device_id_hash   bytea            NULL,
    platform         varchar(16)      NULL,
    app_version      varchar(20)      NULL,
    ip_address       varchar(45)             NULL,
    user_agent       varchar(500)     NULL,
    approximate_city varchar(120)     NULL,

    -- The second factor is a 6-digit code, so the attempt cap is what makes it
    -- safe. Cap and code length are one control, not two.
    attempts         smallint     NOT NULL DEFAULT 0,
    max_attempts     smallint     NOT NULL DEFAULT 5,

    created_at       timestamptz  NOT NULL DEFAULT now(),
    expires_at       timestamptz  NOT NULL,
    consumed_at      timestamptz      NULL,

    CONSTRAINT auth_mfa_challenge_ticket_unique UNIQUE (ticket_hash),
    CONSTRAINT auth_mfa_challenge_platform_valid CHECK (
        platform IS NULL OR platform IN ('android', 'ios', 'web', 'admin')
    )
);

COMMENT ON TABLE auth_mfa_challenge IS
    'Half-completed logins awaiting a second factor. In PostgreSQL because a login '
    'decision cannot depend on a cache (adr/0003).';
COMMENT ON COLUMN auth_mfa_challenge.ticket_hash IS
    'sha256 of the opaque ticket. The ticket is never persisted.';
COMMENT ON COLUMN auth_mfa_challenge.device_id_hash IS
    'Binds the challenge to the device that passed the password step.';

CREATE INDEX auth_mfa_challenge_user_idx ON auth_mfa_challenge (user_id, created_at DESC);
CREATE INDEX auth_mfa_challenge_expiry_idx ON auth_mfa_challenge (expires_at)
    WHERE consumed_at IS NULL;
