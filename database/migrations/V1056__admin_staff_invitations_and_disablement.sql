-- =============================================================================
-- V1056 — Staff invitations and staff disablement (ADMIN_STAFF_CREATE / _DISABLE).
-- =============================================================================
-- admin_staff_invitation
--   Creating a staff account is an invitation, never a password set on
--   somebody's behalf. An ADMIN / SUPER_ADMIN invites an email address to a
--   role; the mailer sends an enrolment link carrying a random token; the
--   invitee signs up (or signs in) themselves, enrols the factor the role needs
--   (TOTP or a passkey for every staff role; a passkey for TRUST_SAFETY_ADMIN
--   and ADMIN), and accepts. Only then is the role granted — or, for the roles
--   ApprovalService puts behind two people, a ROLE_GRANT approval is opened with
--   the inviter as requester.
--
--   The address is not stored: email_hash is SHA-256 of the trimmed, lower-cased
--   address, which is all acceptance needs to match the accepting account's
--   verified primary email; email_hint is a masked form for the console. The
--   token is stored only as its SHA-256.
--
-- admin_staff_disablement
--   Disabling a staff account revokes its staff role grants and every session,
--   and records the grants it removed so re-enabling can restore them (through
--   approval where a direct grant would need one). One open row per account.
--
-- Neither table is append-only: status and lift columns are updated. Default
-- privileges (V1050) give nexora_app DML; nexora_append_only_policy unchanged.
-- Account erasure removes an account's disablement rows and the invitations it
-- accepted; the inviter columns are staff attribution and kept, like the audit log.
-- =============================================================================

CREATE TABLE admin_staff_invitation (
    id               uuid         NOT NULL PRIMARY KEY,
    email_hash       bytea        NOT NULL,
    email_hint       varchar(80)  NOT NULL,
    role             varchar(32)  NOT NULL,
    grant_expires_at timestamptz      NULL,
    token_hash       bytea        NOT NULL,
    invited_by       uuid         NOT NULL,
    justification    varchar(500) NOT NULL,
    status           varchar(16)  NOT NULL DEFAULT 'PENDING',
    created_at       timestamptz  NOT NULL DEFAULT now(),
    expires_at       timestamptz  NOT NULL,
    accepted_at      timestamptz      NULL,
    accepted_user_id uuid             NULL,
    approval_id      uuid             NULL,
    revoked_at       timestamptz      NULL,
    revoked_by       uuid             NULL,

    CONSTRAINT admin_staff_invitation_status_valid
        CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED')),
    CONSTRAINT admin_staff_invitation_accepted_shape
        CHECK ((status = 'ACCEPTED') = (accepted_at IS NOT NULL AND accepted_user_id IS NOT NULL)),
    CONSTRAINT admin_staff_invitation_role_valid
        CHECK (role NOT IN ('USER', 'SERVICE_ACCOUNT', 'SUPER_ADMIN'))
);

CREATE UNIQUE INDEX admin_staff_invitation_token_idx ON admin_staff_invitation (token_hash);
-- One open invitation per address and role; a re-invite revokes the old one first.
CREATE UNIQUE INDEX admin_staff_invitation_pending_idx
    ON admin_staff_invitation (email_hash, role)
    WHERE status = 'PENDING';
CREATE INDEX admin_staff_invitation_created_idx ON admin_staff_invitation (created_at DESC, id DESC);

COMMENT ON TABLE admin_staff_invitation IS
    'Staff invitations (POST /admin/staff/invitations). No address and no token stored, only SHA-256 of each. '
    'A role is granted only when the invitee accepts with a verified matching email and the role''s factor. V1056.';

CREATE TABLE admin_staff_disablement (
    id               uuid         NOT NULL PRIMARY KEY,
    user_id          uuid         NOT NULL,
    disabled_by      uuid         NOT NULL,
    reason           varchar(500) NOT NULL,
    disabled_at      timestamptz  NOT NULL DEFAULT now(),
    revoked_grants   jsonb        NOT NULL DEFAULT '[]'::jsonb,
    sessions_revoked integer      NOT NULL DEFAULT 0,
    lifted_at        timestamptz      NULL,
    lifted_by        uuid             NULL,
    lift_reason      varchar(500)     NULL,

    CONSTRAINT admin_staff_disablement_lift_shape
        CHECK ((lifted_at IS NULL) = (lifted_by IS NULL))
);

CREATE UNIQUE INDEX admin_staff_disablement_open_idx
    ON admin_staff_disablement (user_id)
    WHERE lifted_at IS NULL;

COMMENT ON TABLE admin_staff_disablement IS
    'Staff accounts disabled by POST /admin/staff/{id}/disable: the staff grants removed (to restore on enable) '
    'and the sessions ended. One open row per account. V1056.';
