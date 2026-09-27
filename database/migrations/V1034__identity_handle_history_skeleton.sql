-- ============================================================================
-- V1034: the handle release hold covers look-alikes
--
-- PATCH /users/me/handle holds a handle its previous owner gave up for nexora.identity.handle.release-hold
-- (30 days), so nobody else can take it while every old link, screenshot and mention still points at it. The
-- hold matched previous_handle exactly, so a confusable variant of the released handle (@nexora_he1p for
-- @nexora_help) was free the moment the original was released: the skeleton check at signup only looks at
-- identity_user.handle_normalized, which by then holds the owner's new handle.
--
-- The skeleton is computed in application code (HandleNormaliser.skeleton, the same fold that fills
-- identity_user.handle_normalized), so it is written by the application with each history row. Nullable:
-- rows written before this migration carry none and keep matching on the exact handle only. There were no
-- handle changes before the feature that writes this table, so in practice there are no such rows.
-- ============================================================================
ALTER TABLE identity_handle_history
    ADD COLUMN previous_handle_skeleton varchar(64) NULL;

COMMENT ON COLUMN identity_handle_history.previous_handle_skeleton IS
    'HandleNormaliser.skeleton(previous_handle). The release hold matches on this as well as the exact handle.';

-- The release-hold probe: "has anybody given up this handle, or a look-alike of it, recently".
CREATE INDEX identity_handle_history_previous_skeleton_idx
    ON identity_handle_history (previous_handle_skeleton, changed_at)
    WHERE previous_handle_skeleton IS NOT NULL;
