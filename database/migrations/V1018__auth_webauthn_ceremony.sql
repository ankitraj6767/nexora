-- ---------------------------------------------------------------------------
-- WebAuthn ceremony state
--
-- `auth_webauthn_credential` has existed since V1002 and nothing has ever written to it, because a
-- credential is only half of what WebAuthn needs: every ceremony is challenge-response, and the
-- challenge has to be remembered between the two requests. This migration adds the missing half and
-- extends the credential row with the fields a real registration produces.
--
-- Why a table and not Redis
-- -------------------------
-- Redis is never authoritative in Nexora outside two documented exceptions (`adr/0003`), and neither
-- of them is this. A pending ceremony is a security decision in flight: it must not survive a
-- rollback, must not vanish when a cache node is recycled mid-sign-in, and must be single-use in a
-- way two application instances agree on. `auth_mfa_challenge` (V1012) made the same call for the
-- TOTP ticket and this is the same shape of thing, so it gets the same treatment rather than a
-- different one for no reason.
-- ---------------------------------------------------------------------------

CREATE TABLE auth_webauthn_challenge (
    id              uuid         NOT NULL PRIMARY KEY,

    -- Null is legal and meaningful: a discoverable-credential ("usernameless") assertion does not
    -- know who is authenticating until the authenticator answers. Registration always knows.
    user_id         uuid             NULL,

    -- The raw 32-byte challenge. Stored whole rather than hashed, unlike a bearer token: the client
    -- echoes it back inside signed clientDataJSON and the library compares the two, so the server
    -- needs the original bytes. It is not a credential — knowing a challenge grants nothing without
    -- a private key that will sign over it.
    challenge       bytea        NOT NULL,

    ceremony        varchar(16)  NOT NULL,

    -- Binds an assertion to the login that started it, so a challenge issued for one half-completed
    -- sign-in cannot be redeemed by another. Null for a step-up or an enrolment, where the session
    -- itself is the binding.
    mfa_challenge_id uuid            NULL,

    -- The device that asked for the challenge, re-checked on completion. Same control as
    -- auth_mfa_challenge.device_id_hash and for the same reason.
    device_id_hash  bytea            NULL,

    created_at      timestamptz  NOT NULL DEFAULT now(),
    expires_at      timestamptz  NOT NULL,
    consumed_at     timestamptz      NULL,

    CONSTRAINT auth_webauthn_challenge_ceremony_valid
        CHECK (ceremony IN ('REGISTRATION', 'ASSERTION')),

    -- A registration ceremony must know the account it is enrolling for. Enforced here rather than
    -- only in the service because a null user_id on a registration would create a credential
    -- attached to nobody, and the row is the last place that can refuse it.
    CONSTRAINT auth_webauthn_challenge_registration_has_user
        CHECK (ceremony <> 'REGISTRATION' OR user_id IS NOT NULL)
);

-- The completion lookup: by challenge bytes, unconsumed, unexpired.
CREATE INDEX auth_webauthn_challenge_open_idx
    ON auth_webauthn_challenge (challenge)
    WHERE consumed_at IS NULL;

-- Supersede-on-restart: starting a new ceremony closes the account's previous one, so live
-- challenges do not accumulate.
CREATE INDEX auth_webauthn_challenge_user_open_idx
    ON auth_webauthn_challenge (user_id, created_at DESC)
    WHERE consumed_at IS NULL;

-- The reaper's predicate.
CREATE INDEX auth_webauthn_challenge_expiry_idx ON auth_webauthn_challenge (expires_at);

COMMENT ON TABLE auth_webauthn_challenge IS
    'One in-flight WebAuthn ceremony. Single-use, short-lived, device-bound. Rows are retained '
    'briefly after consumption so a replay is distinguishable from an unknown challenge in the log.';

COMMENT ON COLUMN auth_webauthn_challenge.challenge IS
    'Raw challenge bytes, not a hash: the library compares them against the signed clientDataJSON.';

-- ---------------------------------------------------------------------------
-- Credential columns a real registration produces
--
-- V1002 anticipated the table but not everything the ceremony yields. Added now rather than left to
-- be inferred:
--   aaguid            identifies the authenticator model. Needed to honour an allow/deny list later,
--                     and to tell a user which key they are looking at.
--   uv_capable        whether the authenticator can do user verification (PIN/biometric). A hardware
--                     factor that cannot verify the user is a possession factor only, which is not
--                     what `Role.requiresWebauthn()` is asking for.
--   attestation_type  what was proven about the authenticator's provenance, or NONE.
--   discoverable      whether the credential can be used without the server naming it first.
-- ---------------------------------------------------------------------------

ALTER TABLE auth_webauthn_credential
    ADD COLUMN aaguid           uuid             NULL,
    ADD COLUMN uv_capable       boolean      NOT NULL DEFAULT false,
    ADD COLUMN attestation_type varchar(24)      NULL,
    ADD COLUMN discoverable     boolean      NOT NULL DEFAULT false,
    -- Set when a signature verifies. Distinct from last_used_at, which we also touch on a failed
    -- attempt, so "when did this key last actually work" stays answerable.
    ADD COLUMN last_verified_at timestamptz      NULL;

COMMENT ON COLUMN auth_webauthn_credential.sign_count IS
    'Monotonic per credential. A counter that does not advance is normal for a passkey synced across '
    'devices (both report 0); a counter that goes *backwards* means a clone, and that is refused.';

COMMENT ON COLUMN auth_webauthn_credential.uv_capable IS
    'Whether the authenticator can verify the user, not whether it did on any given assertion.';
