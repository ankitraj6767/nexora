-- =============================================================================
-- V1041 — Invite links (cold-start growth).
--
-- A person mints a link, shares it off-platform, and whoever registers through it
-- follows them (or asks to, when their account needs approval). Owned by
-- socialgraph: redeeming one is a graph write, and the only other module involved
-- (auth, at registration and email verification) reaches it through
-- socialgraph.api.Invites.
--
-- References:
--   backend/api/.../socialgraph/domain/InviteLinkService.java
--   backend/api/.../socialgraph/infrastructure/InviteStore.java
-- =============================================================================

-- ---------------------------------------------------------------------------
-- The links.
--
-- Only the SHA-256 of the token is stored, like a password-reset token: the token
-- is shown to its creator once, and a read of this table cannot be replayed as a
-- link. 128 random bits, so the digest needs no salt.
--
-- A revoked, expired or used-up link answers exactly like one that never existed
-- (404), so the columns below are for the owner's list, never for the public
-- lookup's response.
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_invite (
    id          uuid         NOT NULL PRIMARY KEY,
    inviter_id  uuid         NOT NULL,
    token_hash  bytea        NOT NULL,
    max_uses    integer          NULL,
    use_count   integer      NOT NULL DEFAULT 0,
    expires_at  timestamptz      NULL,
    revoked_at  timestamptz      NULL,
    created_at  timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT socialgraph_invite_token_unique UNIQUE (token_hash),
    CONSTRAINT socialgraph_invite_token_is_sha256 CHECK (octet_length(token_hash) = 32),
    CONSTRAINT socialgraph_invite_max_uses_range
        CHECK (max_uses IS NULL OR max_uses BETWEEN 1 AND 1000),
    -- The redemption path increments with a conditional UPDATE; this is the backstop.
    CONSTRAINT socialgraph_invite_use_count_bounded
        CHECK (use_count >= 0 AND (max_uses IS NULL OR use_count <= max_uses))
);

-- The owner's list, newest first: GET /api/v1/invites.
CREATE INDEX socialgraph_invite_inviter_idx
    ON socialgraph_invite (inviter_id, created_at DESC, id DESC);

-- ---------------------------------------------------------------------------
-- Redemptions. One per invitee: an account joins through at most one link.
--
-- Written at registration (completed_at NULL) and completed at email
-- verification, which is when the use is counted and the follow is created. An
-- account that never verifies never follows anybody and never uses up a link.
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_invite_redemption (
    invitee_id    uuid         NOT NULL PRIMARY KEY,
    invite_id     uuid         NOT NULL REFERENCES socialgraph_invite(id) ON DELETE CASCADE,
    inviter_id    uuid         NOT NULL,
    registered_at timestamptz  NOT NULL DEFAULT now(),
    completed_at  timestamptz      NULL,
    -- What the redemption did to the graph: ACTIVE follow, PENDING request, or
    -- SKIPPED (blocked, or the inviter is no longer active).
    follow_state  varchar(16)      NULL,

    CONSTRAINT socialgraph_invite_redemption_no_self CHECK (invitee_id <> inviter_id),
    CONSTRAINT socialgraph_invite_redemption_follow_state_valid
        CHECK (follow_state IS NULL OR follow_state IN ('ACTIVE', 'PENDING', 'SKIPPED')),
    CONSTRAINT socialgraph_invite_redemption_completion_consistent
        CHECK ((completed_at IS NULL) = (follow_state IS NULL))
);

CREATE INDEX socialgraph_invite_redemption_invite_idx ON socialgraph_invite_redemption (invite_id);
CREATE INDEX socialgraph_invite_redemption_inviter_idx ON socialgraph_invite_redemption (inviter_id);
