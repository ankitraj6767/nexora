-- ============================================================================
-- V1054: interaction limits get a shape, and a held comment records why it is held.
--
-- 1. socialgraph_interaction_limit (V1004) was a user id and an expiry with no
--    writer. PUT /api/v1/users/me/interaction-limits now writes it, and the row
--    needs to say WHAT is limited (comments, messages, mentions) and FROM WHOM
--    (accounts that do not follow the owner, and/or accounts that followed in the
--    last 7 days). Expiry is enforced by every read (expires_at > now()), so a limit
--    lapses on its own without a job; the 1-28 day bound is also a constraint so a
--    bad write cannot create a permanent "temporary" limit.
--
-- 2. comments_comment.held_reason separates the two kinds of HELD:
--      CONTROLS   - the post author's hold-for-review / keyword controls. The
--                   commenter sees "pending review", as before.
--      RESTRICTED - the post author restricts the commenter.
--      LIMITED    - the post author has interaction limits on and the commenter
--                   is in the limited audience.
--    The last two are SILENT holds: the commenter's own view renders the comment as
--    published, because telling them it is held would tell them they are
--    restricted, which is the one thing a restriction must never do. NULL on every
--    non-HELD row; existing HELD rows read as CONTROLS.
--
-- Adding nullable columns without a default is a catalogue-only change. The CHECKs
-- are added NOT VALID and validated separately so the validation scan takes only a
-- SHARE UPDATE EXCLUSIVE lock rather than blocking writes on a large table.
-- No new table: existing grants to nexora_app (V1050) already cover both tables.
-- ============================================================================

ALTER TABLE socialgraph_interaction_limit
    ADD COLUMN IF NOT EXISTS limit_comments   boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS limit_messages   boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS limit_mentions   boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS non_followers    boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS recent_followers boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS updated_at       timestamptz NOT NULL DEFAULT now();

ALTER TABLE socialgraph_interaction_limit
    ADD CONSTRAINT socialgraph_interaction_limit_surface_present
        CHECK (limit_comments OR limit_messages OR limit_mentions) NOT VALID,
    ADD CONSTRAINT socialgraph_interaction_limit_audience_present
        CHECK (non_followers OR recent_followers) NOT VALID,
    -- 28 days plus a minute of slack for the clock read between enabled_at and expires_at.
    ADD CONSTRAINT socialgraph_interaction_limit_duration_bounded
        CHECK (expires_at > enabled_at
               AND expires_at <= enabled_at + interval '28 days' + interval '1 minute') NOT VALID;

ALTER TABLE socialgraph_interaction_limit VALIDATE CONSTRAINT socialgraph_interaction_limit_surface_present;
ALTER TABLE socialgraph_interaction_limit VALIDATE CONSTRAINT socialgraph_interaction_limit_audience_present;
ALTER TABLE socialgraph_interaction_limit VALIDATE CONSTRAINT socialgraph_interaction_limit_duration_bounded;

COMMENT ON TABLE socialgraph_interaction_limit IS
    'Temporary (1-28 day) victim-protective limits on comments, messages and mentions from non-followers '
    'and/or followers of under 7 days. One row per owner; expiry is enforced by every read. V1054.';

ALTER TABLE comments_comment
    ADD COLUMN IF NOT EXISTS held_reason varchar(16) NULL;

ALTER TABLE comments_comment
    ADD CONSTRAINT comments_comment_held_reason_valid
        CHECK (held_reason IS NULL
               OR (state = 'HELD' AND held_reason IN ('CONTROLS', 'RESTRICTED', 'LIMITED'))) NOT VALID;

ALTER TABLE comments_comment VALIDATE CONSTRAINT comments_comment_held_reason_valid;

COMMENT ON COLUMN comments_comment.held_reason IS
    'Why a HELD comment is held. RESTRICTED and LIMITED are silent: the commenter sees their comment as '
    'published. NULL on non-HELD rows; a NULL on a HELD row predates V1054 and means CONTROLS.';
