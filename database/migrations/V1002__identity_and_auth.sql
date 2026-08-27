-- ============================================================================
-- V1002 - Identity and authentication
--
-- The account record, its contact points, its roles, and everything needed to
-- prove who someone is.
--
-- References:
--   docs/database/ERD.md sections 2
--   docs/security/RBAC_MATRIX.md section 2
--   docs/security/THREAT_MODEL.md T-01, T-03, T-16, T-30, T-35
--
-- IP addresses are varchar(45), not inet.
--   inet would be the better type in the abstract: it supports subnet-containment
--   operators, which is exactly the query shape the anti-bot clustering wants
--   ("how many signups from this /24"). It is not used here because Hibernate 6
--   maps inet only to java.net.InetAddress, and adopting that Java type across
--   five tables to enable a query nobody issues yet is the wrong order of work.
--   Subnet grouping currently happens in application code (RateLimiter.subnetKey).
--   When a real SQL-side subnet query is needed, the change is a migration to inet
--   plus an InetAddress mapping - not a redesign. 45 characters is the longest
--   possible textual IPv6 form, including an embedded IPv4 suffix.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- identity_user - the account
-- ---------------------------------------------------------------------------

CREATE TABLE identity_user (
    id                      uuid         NOT NULL PRIMARY KEY,

    handle                  varchar(24)  NOT NULL,
    -- Confusable skeleton for impersonation detection. Two handles that look the
    -- same to a human collapse to the same value here, so a lookalike of a
    -- verified account is detectable at registration rather than after a report.
    handle_normalized       varchar(64)  NOT NULL,

    display_name            varchar(50)  NOT NULL,

    state                   varchar(24)  NOT NULL DEFAULT 'PENDING_VERIFICATION',
    account_type            varchar(16)  NOT NULL DEFAULT 'PERSONAL',

    -- Write-once at signup. Correction requires admin:user:dob:correct with
    -- evidence, because a self-service change is an age-gate bypass (T-35).
    birth_date              date             NULL,
    age_band                varchar(16)      NULL,

    -- Drives which consent defaults and which regional behaviour apply. Resolved
    -- from declared country, then billing country, then coarse IP; ambiguity
    -- resolves to the strictest profile.
    region                  varchar(16)  NOT NULL DEFAULT 'ROW',
    country_code            varchar(2)          NULL,
    locale                  varchar(10)  NOT NULL DEFAULT 'en-IN',
    timezone                varchar(64)  NOT NULL DEFAULT 'Asia/Kolkata',

    -- Cluster of accounts sharing registration signals. Retained so enforcement
    -- can act on the cluster rather than one account at a time (T-14).
    registration_cluster_id uuid             NULL,

    is_staff                boolean      NOT NULL DEFAULT false,
    -- Data-subject restriction request: content stays visible to its existing
    -- audience but is frozen out of ranking, recommendations and analytics.
    restricted_processing   boolean      NOT NULL DEFAULT false,

    -- Coarse to five minutes so presence does not mean a row write per request.
    last_active_at          timestamptz      NULL,

    created_at              timestamptz  NOT NULL DEFAULT now(),
    updated_at              timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT identity_user_handle_unique UNIQUE (handle),
    CONSTRAINT identity_user_handle_normalized_unique UNIQUE (handle_normalized),

    -- The canonical handle rule from CANONICAL_DECISIONS.md section 1, enforced in
    -- the database as well as in application code, because the database is the
    -- only place that sees every writer.
    CONSTRAINT identity_user_handle_format CHECK (
        handle ~ '^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$' AND handle NOT LIKE '%..%'
    ),
    CONSTRAINT identity_user_state_valid CHECK (state IN (
        'PENDING_VERIFICATION', 'ACTIVE', 'DEACTIVATED',
        'SUSPENDED', 'BANNED', 'DELETION_PENDING', 'DELETED'
    )),
    CONSTRAINT identity_user_account_type_valid CHECK (account_type IN (
        'PERSONAL', 'CREATOR', 'BUSINESS', 'ORGANIZATION'
    )),
    CONSTRAINT identity_user_age_band_valid CHECK (age_band IS NULL OR age_band IN (
        'MINOR_UNDER_13', 'MINOR_13_17', 'ADULT_18_PLUS'
    )),
    CONSTRAINT identity_user_region_valid CHECK (region IN ('EU_UK', 'IN', 'US_STATE', 'ROW')),
    -- Under-13 accounts are refused at signup, so one existing here is a data bug.
    CONSTRAINT identity_user_no_under_13 CHECK (age_band IS DISTINCT FROM 'MINOR_UNDER_13')
);

COMMENT ON TABLE identity_user IS 'The account. Owned by the identity module.';
COMMENT ON COLUMN identity_user.handle_normalized IS
    'Confusable skeleton (NFKC + confusable folding). Unique, so a lookalike handle is rejected.';
COMMENT ON COLUMN identity_user.birth_date IS
    'Write-once. Changing it requires admin:user:dob:correct with evidence (THREAT_MODEL.md T-35).';
COMMENT ON COLUMN identity_user.is_staff IS
    'A staff account holds no product role and cannot post (RBAC_MATRIX.md section 5.4).';

CREATE TRIGGER identity_user_touch
    BEFORE UPDATE ON identity_user
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

-- Partial: the interesting rows are the minority, and every read path filters on
-- ACTIVE. A full index on state would be almost entirely one value.
CREATE INDEX identity_user_non_active_idx ON identity_user (state)
    WHERE state <> 'ACTIVE';

CREATE INDEX identity_user_cluster_idx ON identity_user (registration_cluster_id)
    WHERE registration_cluster_id IS NOT NULL;

CREATE INDEX identity_user_active_recent_idx ON identity_user (last_active_at DESC)
    WHERE state = 'ACTIVE';

-- Trigram index for handle autocomplete and typo tolerance. This is what lets
-- Phase 1-6 ship search without OpenSearch.
CREATE INDEX identity_user_handle_trgm_idx ON identity_user USING gin (handle gin_trgm_ops);
CREATE INDEX identity_user_display_name_trgm_idx
    ON identity_user USING gin (display_name gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- Reserved handles
--
-- Kept in a table rather than a code constant so that reserving a name during an
-- incident (an impersonation campaign against a brand) does not need a deploy.
-- Availability checks report a reserved handle as simply unavailable, so the
-- reserved list is not enumerable.
-- ---------------------------------------------------------------------------

CREATE TABLE identity_reserved_handle (
    handle     varchar(24)  NOT NULL PRIMARY KEY,
    reason     varchar(200) NOT NULL,
    created_at timestamptz  NOT NULL DEFAULT now()
);

INSERT INTO identity_reserved_handle (handle, reason) VALUES
    ('nexora',   'Brand'),
    ('admin',    'Impersonation risk'),
    ('support',  'Impersonation risk'),
    ('help',     'Impersonation risk'),
    ('security', 'Impersonation risk'),
    ('official', 'Impersonation risk'),
    ('team',     'Impersonation risk'),
    ('staff',    'Impersonation risk'),
    ('moderator','Impersonation risk'),
    ('root',     'Reserved'),
    ('api',      'Route collision'),
    ('www',      'Route collision'),
    ('about',    'Route collision'),
    ('settings', 'Route collision'),
    ('login',    'Route collision'),
    ('signup',   'Route collision'),
    ('search',   'Route collision'),
    ('explore',  'Route collision'),
    ('messages', 'Route collision'),
    ('legal',    'Route collision'),
    ('privacy',  'Route collision'),
    ('terms',    'Route collision'),
    ('status',   'Route collision');

-- ---------------------------------------------------------------------------
-- Handle history
--
-- Retained two years so an impersonation investigation can see that an account
-- recently wore a different name. Visible only to case-bound staff.
-- ---------------------------------------------------------------------------

CREATE TABLE identity_handle_history (
    id             uuid        NOT NULL PRIMARY KEY,
    user_id        uuid        NOT NULL REFERENCES identity_user(id) ON DELETE CASCADE,
    previous_handle varchar(24) NOT NULL,
    new_handle     varchar(24) NOT NULL,
    changed_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX identity_handle_history_user_idx
    ON identity_handle_history (user_id, changed_at DESC);
CREATE INDEX identity_handle_history_previous_idx
    ON identity_handle_history (previous_handle);

-- ---------------------------------------------------------------------------
-- Contact points
--
-- The lookup_hash column is what contact discovery queries - never the
-- plaintext. sha256(normalised || serverPepper), so an attacker who obtains the
-- table cannot reverse it into an address book without the pepper, and discovery
-- callers submit hashes rather than addresses (T-16).
-- ---------------------------------------------------------------------------

CREATE TABLE identity_email (
    id           uuid         NOT NULL PRIMARY KEY,
    user_id      uuid         NOT NULL REFERENCES identity_user(id) ON DELETE CASCADE,
    address      varchar(320) NOT NULL,
    -- Gmail dot-and-plus folding applied, lower-cased.
    normalized   varchar(320) NOT NULL,
    lookup_hash  bytea        NOT NULL,
    is_primary   boolean      NOT NULL DEFAULT true,
    verified_at  timestamptz      NULL,
    created_at   timestamptz  NOT NULL DEFAULT now()
);

COMMENT ON COLUMN identity_email.lookup_hash IS
    'sha256(normalized || serverPepper). Contact discovery matches on this, never on the address.';

-- Unique only among VERIFIED addresses. Two people may typo the same address
-- during signup; only one can prove ownership.
CREATE UNIQUE INDEX identity_email_verified_unique
    ON identity_email (normalized) WHERE verified_at IS NOT NULL;
CREATE UNIQUE INDEX identity_email_lookup_hash_unique
    ON identity_email (lookup_hash) WHERE verified_at IS NOT NULL;
CREATE INDEX identity_email_user_idx ON identity_email (user_id);
-- The reaper for unverified contacts.
CREATE INDEX identity_email_unverified_idx
    ON identity_email (created_at) WHERE verified_at IS NULL;

CREATE TABLE identity_phone (
    id           uuid         NOT NULL PRIMARY KEY,
    user_id      uuid         NOT NULL REFERENCES identity_user(id) ON DELETE CASCADE,
    e164         varchar(20)  NOT NULL,
    normalized   varchar(20)  NOT NULL,
    lookup_hash  bytea        NOT NULL,
    country_code varchar(2)          NULL,
    is_primary   boolean      NOT NULL DEFAULT true,
    verified_at  timestamptz      NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT identity_phone_e164_format CHECK (e164 ~ '^\+[1-9][0-9]{6,18}$')
);

CREATE UNIQUE INDEX identity_phone_verified_unique
    ON identity_phone (normalized) WHERE verified_at IS NOT NULL;
CREATE UNIQUE INDEX identity_phone_lookup_hash_unique
    ON identity_phone (lookup_hash) WHERE verified_at IS NOT NULL;
CREATE INDEX identity_phone_user_idx ON identity_phone (user_id);
CREATE INDEX identity_phone_unverified_idx
    ON identity_phone (created_at) WHERE verified_at IS NULL;

-- ---------------------------------------------------------------------------
-- Roles - the authorization source of truth
--
-- Read on every request. No role ever appears in a JWT, which is what makes a
-- revocation take effect in seconds instead of at token expiry (adr/0007).
-- ---------------------------------------------------------------------------

CREATE TABLE identity_user_role (
    id            uuid         NOT NULL PRIMARY KEY,
    user_id       uuid         NOT NULL REFERENCES identity_user(id) ON DELETE CASCADE,
    role          varchar(32)  NOT NULL,
    granted_by    uuid             NULL,
    granted_at    timestamptz  NOT NULL DEFAULT now(),
    -- Time-boxed grants. A break-glass or temporary elevation must expire on its
    -- own rather than relying on someone remembering to revoke it.
    expires_at    timestamptz      NULL,
    justification varchar(500)     NULL,

    CONSTRAINT identity_user_role_unique UNIQUE (user_id, role),
    CONSTRAINT identity_user_role_valid CHECK (role IN (
        'USER', 'CREATOR', 'BUSINESS',
        'SUPPORT', 'MODERATOR', 'SENIOR_MODERATOR', 'TRUST_SAFETY_ADMIN',
        'ANALYST', 'OPERATIONS_ADMIN', 'ADMIN', 'SUPER_ADMIN', 'SERVICE_ACCOUNT'
    ))
);

COMMENT ON TABLE identity_user_role IS
    'THE authorization source of truth. Loaded per request by PrincipalLoader.';

CREATE INDEX identity_user_role_user_idx ON identity_user_role (user_id);
-- Partial: staff roles are rare, and "list everyone with role X" is a staff-tool
-- query that must not scan every USER row.
CREATE INDEX identity_user_role_role_idx ON identity_user_role (role)
    WHERE role <> 'USER';
CREATE INDEX identity_user_role_expiring_idx ON identity_user_role (expires_at)
    WHERE expires_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Registration clustering and signup attempts (anti-bot)
-- ---------------------------------------------------------------------------

CREATE TABLE identity_registration_cluster (
    id            uuid        NOT NULL PRIMARY KEY,
    signal_type   varchar(32) NOT NULL,
    signal_hash   bytea       NOT NULL,
    account_count integer     NOT NULL DEFAULT 1,
    flagged       boolean     NOT NULL DEFAULT false,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT identity_registration_cluster_signal_unique UNIQUE (signal_type, signal_hash),
    CONSTRAINT identity_registration_cluster_signal_valid CHECK (signal_type IN (
        'DEVICE_ID', 'IP_SUBNET', 'ASN', 'EMAIL_DOMAIN', 'CLIENT_FINGERPRINT'
    ))
);

COMMENT ON TABLE identity_registration_cluster IS
    'Groups accounts sharing registration signals so enforcement can act on the cluster (T-14). '
    'Signals are hashed; retained 180 days per PRIVACY_MODEL.md section 7.';

CREATE INDEX identity_registration_cluster_flagged_idx
    ON identity_registration_cluster (last_seen_at DESC) WHERE flagged;

CREATE TABLE identity_signup_attempt (
    id                 uuid        NOT NULL PRIMARY KEY,
    -- Null when the attempt was refused before an account existed.
    user_id            uuid            NULL,
    method             varchar(16) NOT NULL,
    -- Truncated to /24 or /48 after 90 days by IpTruncationWorker.
    ip_address         varchar(45)            NULL,
    device_id_hash     bytea           NULL,
    email_domain       varchar(255)    NULL,
    client_fingerprint varchar(128)    NULL,
    outcome            varchar(24) NOT NULL,
    refusal_reason     varchar(64)     NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT identity_signup_attempt_method_valid
        CHECK (method IN ('EMAIL', 'PHONE', 'GOOGLE', 'APPLE')),
    CONSTRAINT identity_signup_attempt_outcome_valid
        CHECK (outcome IN ('CREATED', 'REFUSED', 'THROTTLED', 'DUPLICATE'))
);

CREATE INDEX identity_signup_attempt_ip_idx ON identity_signup_attempt (ip_address, created_at DESC);
CREATE INDEX identity_signup_attempt_device_idx
    ON identity_signup_attempt (device_id_hash, created_at DESC);
CREATE INDEX identity_signup_attempt_created_idx ON identity_signup_attempt (created_at);

-- ---------------------------------------------------------------------------
-- Tombstone
--
-- Written at the point of no return in the deletion saga. The only structural
-- link between a deleted identity and the pseudonymised records that must
-- survive (moderation history, audit log, ban signals). Contains no plaintext
-- PII. See PRIVACY_MODEL.md section 6.2 step 4.
-- ---------------------------------------------------------------------------

CREATE TABLE identity_user_tombstone (
    user_id                 uuid        NOT NULL PRIMARY KEY,
    -- HMAC(userId, pseudonymisationKey). The key lives in Secrets Manager and is
    -- never exported, so a surviving record cannot be walked back to a person.
    pseudonym_id            bytea       NOT NULL,
    deletion_request_id     uuid        NOT NULL,
    deleted_at              timestamptz NOT NULL DEFAULT now(),
    handle_hash             bytea           NULL,
    contact_hashes          bytea[]         NULL,
    registration_cluster_id uuid            NULL,
    ban_signal_flags        varchar(32)[]   NULL,
    retention_exceptions    jsonb           NULL,
    -- request date + 35 days. The date on which the last backup containing this
    -- person's data expires; stated to the user in the deletion confirmation.
    backup_horizon          date        NOT NULL,

    CONSTRAINT identity_user_tombstone_pseudonym_unique UNIQUE (pseudonym_id)
);

COMMENT ON TABLE identity_user_tombstone IS
    'Post-deletion pseudonym mapping. No plaintext PII. See PRIVACY_MODEL.md section 6.2.';

-- ---------------------------------------------------------------------------
-- Credentials
-- ---------------------------------------------------------------------------

CREATE TABLE auth_credential (
    user_id           uuid         NOT NULL PRIMARY KEY,
    password_hash     varchar(255) NOT NULL,
    algorithm         varchar(32)  NOT NULL DEFAULT 'ARGON2ID',
    -- The m/t/p that produced this hash, so raising parameters is a
    -- rehash-on-next-login rather than a migration.
    params            jsonb        NOT NULL,
    breach_checked_at timestamptz      NULL,
    updated_at        timestamptz  NOT NULL DEFAULT now()
);

COMMENT ON COLUMN auth_credential.params IS
    'Argon2id parameters used for this hash. Enables rehash-on-login when the target cost changes.';

-- ---------------------------------------------------------------------------
-- Sessions and devices
-- ---------------------------------------------------------------------------

CREATE TABLE auth_session (
    id               uuid         NOT NULL PRIMARY KEY,
    user_id          uuid         NOT NULL,
    device_id_hash   bytea            NULL,
    platform         varchar(16)      NULL,
    app_version      varchar(20)      NULL,
    ip_address       varchar(45)             NULL,
    user_agent       varchar(500)     NULL,
    -- City-level only. Precise geolocation is not collected anywhere in Nexora.
    approximate_city varchar(120)     NULL,
    -- What was actually used to authenticate. Drives MFA and step-up checks.
    auth_methods     varchar(24)[] NOT NULL DEFAULT '{}',
    last_step_up_at  timestamptz      NULL,
    created_at       timestamptz  NOT NULL DEFAULT now(),
    last_seen_at     timestamptz  NOT NULL DEFAULT now(),
    revoked_at       timestamptz      NULL,
    revoke_reason    varchar(64)      NULL,

    CONSTRAINT auth_session_platform_valid CHECK (
        platform IS NULL OR platform IN ('android', 'ios', 'web', 'admin')
    )
);

COMMENT ON COLUMN auth_session.auth_methods IS
    'AMR values (pwd, otp, webauthn, oauth). What happened, not what the account can do.';

-- Active sessions first: the "your devices" screen and the revoke-all path both
-- want the live ones, and revoked rows are retained 90 days for investigation.
CREATE INDEX auth_session_user_active_idx
    ON auth_session (user_id, last_seen_at DESC) WHERE revoked_at IS NULL;
CREATE INDEX auth_session_user_all_idx ON auth_session (user_id, created_at DESC);
CREATE INDEX auth_session_reaper_idx ON auth_session (revoked_at) WHERE revoked_at IS NOT NULL;

CREATE TABLE auth_device (
    id               uuid         NOT NULL PRIMARY KEY,
    user_id          uuid         NOT NULL,
    device_id_hash   bytea        NOT NULL,
    platform         varchar(16)      NULL,
    label            varchar(120)     NULL,
    push_token       varchar(500)     NULL,
    trusted_at       timestamptz      NULL,
    first_seen_at    timestamptz  NOT NULL DEFAULT now(),
    last_seen_at     timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT auth_device_unique UNIQUE (user_id, device_id_hash)
);

COMMENT ON COLUMN auth_device.trusted_at IS
    'Set after a successful new-device verification. An untrusted device triggers the extra check.';

-- ---------------------------------------------------------------------------
-- Refresh tokens
--
-- Rotation with family reuse detection: replaying a used token revokes the whole
-- family, because a replay means either a stolen token or a broken client and
-- both warrant ending the lineage (T-03).
-- ---------------------------------------------------------------------------

CREATE TABLE auth_refresh_token (
    id             uuid        NOT NULL PRIMARY KEY,
    session_id     uuid        NOT NULL REFERENCES auth_session(id) ON DELETE CASCADE,
    user_id        uuid        NOT NULL,
    -- All tokens descended from one login share a family id.
    family_id      uuid        NOT NULL,
    -- sha256 of the token. The token itself is never stored, so a database dump
    -- does not yield usable refresh tokens.
    token_hash     bytea       NOT NULL,
    device_id_hash bytea           NULL,
    issued_at      timestamptz NOT NULL DEFAULT now(),
    expires_at     timestamptz NOT NULL,
    used_at        timestamptz     NULL,
    revoked_at     timestamptz     NULL,
    revoke_reason  varchar(64)     NULL,
    replaced_by    uuid            NULL,

    CONSTRAINT auth_refresh_token_hash_unique UNIQUE (token_hash)
);

COMMENT ON COLUMN auth_refresh_token.family_id IS
    'Lineage from one login. Reuse of a used token revokes the entire family (THREAT_MODEL.md T-03).';

CREATE INDEX auth_refresh_token_family_idx ON auth_refresh_token (family_id);
CREATE INDEX auth_refresh_token_session_idx ON auth_refresh_token (session_id);
CREATE INDEX auth_refresh_token_expiry_idx ON auth_refresh_token (expires_at)
    WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- Second factors
-- ---------------------------------------------------------------------------

CREATE TABLE auth_mfa_totp (
    user_id      uuid         NOT NULL PRIMARY KEY,
    -- Encrypted at rest with a KMS-derived key, not stored in the clear.
    secret_encrypted bytea    NOT NULL,
    digits       smallint     NOT NULL DEFAULT 6,
    period_seconds smallint   NOT NULL DEFAULT 30,
    confirmed_at timestamptz      NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),
    last_used_at timestamptz      NULL
);

COMMENT ON TABLE auth_mfa_totp IS
    'TOTP enrolment. Unconfirmed rows are an in-progress enrolment and do not satisfy MFA.';

CREATE TABLE auth_recovery_code (
    id         uuid        NOT NULL PRIMARY KEY,
    user_id    uuid        NOT NULL,
    code_hash  bytea       NOT NULL,
    used_at    timestamptz     NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT auth_recovery_code_hash_unique UNIQUE (code_hash)
);

CREATE INDEX auth_recovery_code_user_unused_idx
    ON auth_recovery_code (user_id) WHERE used_at IS NULL;

CREATE TABLE auth_webauthn_credential (
    id              uuid         NOT NULL PRIMARY KEY,
    user_id         uuid         NOT NULL,
    credential_id   bytea        NOT NULL,
    public_key      bytea        NOT NULL,
    -- Monotonic per credential. A counter that goes backwards means a cloned
    -- authenticator, which is the one thing this field exists to detect.
    sign_count      bigint       NOT NULL DEFAULT 0,
    transports      varchar(16)[]    NULL,
    label           varchar(120)     NULL,
    backed_up       boolean      NOT NULL DEFAULT false,
    created_at      timestamptz  NOT NULL DEFAULT now(),
    last_used_at    timestamptz      NULL,

    CONSTRAINT auth_webauthn_credential_id_unique UNIQUE (credential_id)
);

CREATE INDEX auth_webauthn_credential_user_idx ON auth_webauthn_credential (user_id);

CREATE TABLE auth_oauth_identity (
    id           uuid         NOT NULL PRIMARY KEY,
    user_id      uuid         NOT NULL,
    provider     varchar(16)  NOT NULL,
    subject      varchar(255) NOT NULL,
    email        varchar(320)     NULL,
    linked_at    timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT auth_oauth_identity_unique UNIQUE (provider, subject),
    CONSTRAINT auth_oauth_identity_provider_valid CHECK (provider IN ('GOOGLE', 'APPLE'))
);

CREATE INDEX auth_oauth_identity_user_idx ON auth_oauth_identity (user_id);

-- ---------------------------------------------------------------------------
-- One-time challenges
-- ---------------------------------------------------------------------------

CREATE TABLE auth_password_reset (
    id         uuid        NOT NULL PRIMARY KEY,
    user_id    uuid        NOT NULL,
    token_hash bytea       NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz     NULL,
    requested_ip varchar(45)          NULL,

    CONSTRAINT auth_password_reset_token_unique UNIQUE (token_hash)
);

COMMENT ON TABLE auth_password_reset IS
    'Single-use, 30-minute reset tokens. Only the hash is stored (THREAT_MODEL.md T-02).';

CREATE INDEX auth_password_reset_user_idx ON auth_password_reset (user_id, created_at DESC);
CREATE INDEX auth_password_reset_expiry_idx ON auth_password_reset (expires_at) WHERE used_at IS NULL;

CREATE TABLE auth_otp_challenge (
    id          uuid        NOT NULL PRIMARY KEY,
    user_id     uuid            NULL,
    purpose     varchar(32) NOT NULL,
    channel     varchar(16) NOT NULL,
    destination_hash bytea  NOT NULL,
    code_hash   bytea       NOT NULL,
    attempts    smallint    NOT NULL DEFAULT 0,
    max_attempts smallint   NOT NULL DEFAULT 5,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    consumed_at timestamptz     NULL,

    CONSTRAINT auth_otp_challenge_purpose_valid CHECK (purpose IN (
        'EMAIL_VERIFICATION', 'PHONE_VERIFICATION', 'LOGIN_MFA',
        'DEVICE_VERIFICATION', 'CONTACT_CHANGE', 'ACCOUNT_RECOVERY'
    )),
    CONSTRAINT auth_otp_challenge_channel_valid CHECK (channel IN ('EMAIL', 'SMS', 'PUSH'))
);

CREATE INDEX auth_otp_challenge_user_idx ON auth_otp_challenge (user_id, created_at DESC);
CREATE INDEX auth_otp_challenge_destination_idx
    ON auth_otp_challenge (destination_hash, created_at DESC);
CREATE INDEX auth_otp_challenge_expiry_idx ON auth_otp_challenge (expires_at)
    WHERE consumed_at IS NULL;

-- ---------------------------------------------------------------------------
-- Login and security events
--
-- Feeds the "your recent sign-ins" screen, new-device alerts, and the
-- credential-stuffing detector.
-- ---------------------------------------------------------------------------

CREATE TABLE security_login_event (
    id               uuid        NOT NULL PRIMARY KEY,
    -- Null for an attempt against an address that does not exist. Recorded
    -- anyway, because the pattern of misses is the credential-stuffing signal.
    user_id          uuid            NULL,
    outcome          varchar(32) NOT NULL,
    failure_reason   varchar(64)     NULL,
    method           varchar(16)     NULL,
    ip_address       varchar(45)            NULL,
    asn              integer         NULL,
    approximate_city varchar(120)    NULL,
    device_id_hash   bytea           NULL,
    platform         varchar(16)     NULL,
    app_version      varchar(20)     NULL,
    is_new_device    boolean     NOT NULL DEFAULT false,
    session_id       uuid            NULL,
    request_id       varchar(64)     NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT security_login_event_outcome_valid CHECK (outcome IN (
        'SUCCESS', 'FAILED_CREDENTIALS', 'FAILED_MFA', 'FAILED_LOCKED',
        'FAILED_UNKNOWN_ACCOUNT', 'FAILED_STATE', 'THROTTLED'
    ))
);

COMMENT ON TABLE security_login_event IS
    'Login attempts, successful and not. IP addresses truncated after 90 days by IpTruncationWorker.';

CREATE INDEX security_login_event_user_idx ON security_login_event (user_id, created_at DESC);
CREATE INDEX security_login_event_ip_idx ON security_login_event (ip_address, created_at DESC);
CREATE INDEX security_login_event_asn_failures_idx
    ON security_login_event (asn, created_at DESC)
    WHERE outcome <> 'SUCCESS';
CREATE INDEX security_login_event_created_idx ON security_login_event (created_at);
