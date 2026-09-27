-- ============================================================================
-- V1027 - Google and Apple sign-in
--
-- `auth_oauth_identity` (V1002) has existed since the first migration with
-- nothing writing it. Two short-lived tables make the flows around it safe.
--
-- 1. auth_oauth_authorization - the single-use nonce behind every provider
--    round trip.
--
--    The API issues the nonce, the provider signs it into the ID token, and the
--    API accepts the token only while this row is unconsumed. That is what
--    makes a captured ID token worthless: it carries a nonce that has already
--    been spent, or one we never issued. Only the sha256 is stored. A LINK row is
--    bound to the account that asked (after it re-confirmed its password or
--    stepped up), so a link token cannot be redeemed into somebody else's
--    session. In PostgreSQL rather than Redis because a sign-in decision must
--    not depend on a cache (adr/0003).
--
-- 2. auth_oauth_signup - "this Google account is new to us; choose a handle".
--
--    A first sign-in cannot create the account on the spot: a handle and a
--    birth date (the under-13 gate) have to come from the person. The verified
--    provider identity waits here, keyed by the sha256 of a 15-minute ticket,
--    until the signup form is submitted. It holds an email address, so it is
--    purged soon after expiry by OAuthMaintenance.
--
-- 3. `oauth` becomes a first factor on a half-completed login, alongside pwd and
--    sms (V1026), so an account with TOTP that signs in with Google records
--    amr = [oauth, otp] rather than claiming a password was used.
--
-- Additive only; the previous release reads none of it.
-- ============================================================================

CREATE TABLE auth_oauth_authorization (
    id            uuid         NOT NULL PRIMARY KEY,
    nonce_hash    bytea        NOT NULL,
    provider      varchar(16)  NOT NULL,
    purpose       varchar(16)  NOT NULL,
    -- Set for LINK only: the account that re-confirmed itself before the redirect.
    user_id       uuid             NULL,
    created_at    timestamptz  NOT NULL DEFAULT now(),
    expires_at    timestamptz  NOT NULL,
    consumed_at   timestamptz      NULL,

    CONSTRAINT auth_oauth_authorization_nonce_unique UNIQUE (nonce_hash),
    CONSTRAINT auth_oauth_authorization_provider_valid CHECK (provider IN ('GOOGLE', 'APPLE')),
    CONSTRAINT auth_oauth_authorization_purpose_valid CHECK (purpose IN ('SIGN_IN', 'LINK')),
    CONSTRAINT auth_oauth_authorization_link_has_user CHECK (purpose <> 'LINK' OR user_id IS NOT NULL)
);

CREATE INDEX auth_oauth_authorization_expiry_idx ON auth_oauth_authorization (expires_at);
CREATE INDEX auth_oauth_authorization_user_idx ON auth_oauth_authorization (user_id)
    WHERE user_id IS NOT NULL;

COMMENT ON TABLE auth_oauth_authorization IS
    'Single-use nonces for Google/Apple round trips. Only sha256(nonce) is stored.';

CREATE TABLE auth_oauth_signup (
    id            uuid         NOT NULL PRIMARY KEY,
    ticket_hash   bytea        NOT NULL,
    provider      varchar(16)  NOT NULL,
    subject       varchar(255) NOT NULL,
    email         varchar(320) NOT NULL,
    display_name  varchar(100)     NULL,
    created_at    timestamptz  NOT NULL DEFAULT now(),
    expires_at    timestamptz  NOT NULL,
    consumed_at   timestamptz      NULL,

    CONSTRAINT auth_oauth_signup_ticket_unique UNIQUE (ticket_hash),
    CONSTRAINT auth_oauth_signup_provider_valid CHECK (provider IN ('GOOGLE', 'APPLE'))
);

CREATE INDEX auth_oauth_signup_expiry_idx ON auth_oauth_signup (expires_at);

COMMENT ON TABLE auth_oauth_signup IS
    'A verified provider identity waiting for the person to choose a handle. 15-minute ticket; purged after.';

ALTER TABLE auth_mfa_challenge DROP CONSTRAINT auth_mfa_challenge_first_factor_valid;
ALTER TABLE auth_mfa_challenge
    ADD CONSTRAINT auth_mfa_challenge_first_factor_valid CHECK (first_factor IN ('pwd', 'sms', 'oauth'));
