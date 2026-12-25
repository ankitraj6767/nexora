-- The recipient tray scans bounded pending candidates by exact (created_at, id) keyset before applying
-- current visibility. Include the UUID tie-break so same-time invitations need no separate sort.
-- Additive: retain the existing timestamp index; no invitation state or historical row is changed.
CREATE INDEX communities_invite_pending_keyset_idx
    ON communities_invite (invitee_id, created_at DESC, id DESC)
    WHERE state = 'PENDING';
