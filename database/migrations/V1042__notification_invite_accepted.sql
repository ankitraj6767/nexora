-- ============================================================================
-- V1042 - Notification category: INVITE_ACCEPTED
--
-- Goes to the inviter when somebody who registered through their invite link
-- verifies their email, naming the new account as the actor. Produced from
-- socialgraph.api.InviteEvents.InviteAccepted.
--
-- Widened NOT VALID for the reason V1016 gives: the constraint sits on the
-- partitioned parent, and adding a permitted value cannot invalidate any existing
-- row, so the full scan a validated ADD would take proves nothing.
--
-- nexora_default_notification_preferences() is not redefined. A category missing
-- from the stored JSON falls back to NotificationPreferences' defaults (in-app and
-- push on, email off), which is exactly what this category wants.
--
-- References:
--   backend/api/.../notifications/api/NotificationCategory.java
-- ============================================================================

ALTER TABLE notifications_notification
    DROP CONSTRAINT notifications_notification_category_valid;

ALTER TABLE notifications_notification
    ADD CONSTRAINT notifications_notification_category_valid CHECK (category IN (
        'FOLLOW', 'FOLLOW_REQUEST', 'FRIEND_REQUEST', 'FRIEND_ACCEPTED',
        'REACTION', 'COMMENT', 'REPLY', 'MENTION', 'TAG', 'TAG_REQUEST',
        'REPOST', 'QUOTE', 'MESSAGE', 'MESSAGE_REQUEST', 'MESSAGE_REQUEST_ACCEPTED',
        'COMMUNITY_INVITE', 'COMMUNITY_JOIN_REQUEST', 'COMMUNITY_POST_APPROVED',
        'EVENT_INVITE', 'EVENT_REMINDER', 'PAGE_ACTIVITY', 'CREATOR_UPDATE',
        'SECURITY_ALERT', 'ENFORCEMENT_NOTICE', 'APPEAL_DECIDED',
        'STRIKE_EXPIRED', 'MEDIA_FAILED', 'DATA_REQUEST_READY', 'INVITE_ACCEPTED', 'SYSTEM'
    )) NOT VALID;

COMMENT ON COLUMN notifications_notification.category IS
    'Mirrors NotificationCategory. The constraint is deliberately wider than the enum: values are '
    'permitted here before their module exists, and MESSAGE_REQUEST is permitted but must never be '
    'produced (the message request queue is silent by design).';
