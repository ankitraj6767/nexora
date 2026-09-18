-- ============================================================================
-- V1024 - Contact change history
--
-- `auth_otp_challenge` has permitted purpose 'CONTACT_CHANGE' since V1002 and
-- `Permission.USERS_CONTACT_CHANGE_OWN` has been granted to every USER since the
-- RBAC table was written. No route, no service and no table ever used either:
-- changing the email address on an account was impossible, which also made
-- account recovery impossible for anybody who lost access to their mailbox.
--
-- This table is what the flow needs that the OTP challenge cannot provide:
--   * the cooling period, which needs to know when the last change completed;
--   * a durable record of the change, which the OTP row is not (it is consumed
--     and reaped);
--   * the old address, so a completed change can be reversed by support if the
--     account turns out to have been taken over.
--
-- References:
--   docs/security/THREAT_MODEL.md T-14, T-16
--   docs/security/PRIVACY_MODEL.md section 4
--   docs/api/API_SPEC.md
-- ============================================================================

CREATE TABLE identity_contact_change (
    id                  uuid        NOT NULL PRIMARY KEY,
    user_id             uuid        NOT NULL REFERENCES identity_user(id) ON DELETE CASCADE,

    -- EMAIL today. PHONE is permitted by the constraint and unreachable in
    -- application code, because there is no phone entity at all - adding a phone
    -- has to exist before changing one can.
    channel             varchar(16) NOT NULL,

    -- ------------------------------------------------------------------------
    -- Addresses are stored as peppered hashes, never as plaintext.
    --
    -- This is the one decision in the file worth arguing with, so: the obvious
    -- design keeps `previous_address` in plaintext, because "what was it before"
    -- is exactly what support needs during a takeover investigation. It is also
    -- a permanent, growing table of every address every account has ever used,
    -- which the deletion saga would have to reach and which no existing table
    -- needs to be.
    --
    -- The hash is the same construction `identity_email.lookup_hash` uses
    -- (hmac(pepper, normalised)), so support CAN still answer "was it this
    -- address" by hashing a candidate - they just cannot enumerate. That is the
    -- capability actually required, and it is strictly narrower.
    -- ------------------------------------------------------------------------
    previous_lookup_hash bytea          NULL,
    new_lookup_hash      bytea      NOT NULL,

    requested_at        timestamptz NOT NULL DEFAULT now(),
    -- Null while a code is outstanding. A request that is never confirmed stays
    -- here as evidence, because an unconfirmed change attempt on somebody's
    -- account is a security signal in its own right.
    completed_at        timestamptz     NULL,

    -- The correlation id of the request that completed it, for the audit trail.
    request_id          varchar(64)     NULL,

    CONSTRAINT identity_contact_change_channel_valid
        CHECK (channel IN ('EMAIL', 'PHONE')),
    -- A completed change must have moved away from something. Only the very
    -- first contact on an account has no predecessor, and that is a
    -- verification rather than a change, so it never lands here.
    CONSTRAINT identity_contact_change_completed_has_previous
        CHECK (completed_at IS NULL OR previous_lookup_hash IS NOT NULL)
);

COMMENT ON TABLE identity_contact_change IS
    'Every completed or attempted change of a primary contact. Drives the cooling period and is the '
    'record support needs to reverse a change made by an attacker.';

-- The cooling-period query: the newest completed change for one account.
CREATE INDEX identity_contact_change_user_completed_idx
    ON identity_contact_change (user_id, channel, completed_at DESC)
    WHERE completed_at IS NOT NULL;

-- Outstanding requests, for the "you have a pending change" surface and for the
-- reaper.
CREATE INDEX identity_contact_change_pending_idx
    ON identity_contact_change (user_id, requested_at DESC)
    WHERE completed_at IS NULL;

-- Abuse signal: one address being the target of changes from many accounts is
-- account-takeover consolidation, and it is invisible per-account.
CREATE INDEX identity_contact_change_new_hash_idx
    ON identity_contact_change (new_lookup_hash, requested_at DESC);

-- ---------------------------------------------------------------------------
-- identity_email gains nothing structurally, but the uniqueness rule needs a
-- note because the change flow depends on it.
--
-- `identity_email_verified_unique` is unique on `normalized` only WHERE
-- verified_at IS NOT NULL. That is what makes a change safe to perform as
-- "insert the new row verified, then drop the old one" inside one transaction:
-- the new row cannot collide with another account's verified address, and the
-- old row's disappearance frees its address for reuse.
--
-- It also means the ordering matters. Inserting the new verified row BEFORE
-- deleting the old one is correct - if it were reversed, a crash in between
-- would leave an account with no verified address and therefore no way to sign
-- in or recover.
-- ---------------------------------------------------------------------------

COMMENT ON INDEX identity_email_verified_unique IS
    'Uniqueness holds only among verified addresses. ContactChangeService relies on this: it inserts '
    'the new verified row before removing the old, so a crash cannot leave an account unreachable.';
