-- ============================================================================
-- V1075 - Notification category: EVENT_DISCUSSION
--
-- Goes to an event's host and co-hosts when somebody writes in the event's
-- discussion thread (POST /api/v1/events/{eventId}/discussion, V1062), naming the
-- author as the actor and the event as the target, so a busy thread groups onto
-- one row per host ("Priya and 4 others posted in ..."). Produced from
-- posts.api.PostEvents.EventDiscussionPosted.
--
-- Widened NOT VALID for the reason V1016 gives: the constraint sits on the
-- partitioned parent, and adding a permitted value cannot invalidate any existing
-- row, so the full scan a validated ADD would take proves nothing.
--
-- nexora_default_notification_preferences() is not redefined. A category missing
-- from the stored JSON falls back to NotificationPreferences' defaults (in-app and
-- push on, email off), which is exactly what this category wants - the same
-- reasoning V1042 gives for INVITE_ACCEPTED.
--
-- notifications_group has no category constraint, so it needs no change. No table
-- is created, so the grants from V1050 are unaffected.
--
-- References:
--   backend/api/.../notifications/api/NotificationCategory.java
--   backend/api/.../posts/api/PostEvents.java (EventDiscussionPosted)
-- ============================================================================
ALTER TABLE notifications_notification
    DROP CONSTRAINT notifications_notification_category_valid;
ALTER TABLE notifications_notification
    ADD CONSTRAINT notifications_notification_category_valid CHECK (category IN (
        'FOLLOW', 'FOLLOW_REQUEST', 'FRIEND_REQUEST', 'FRIEND_ACCEPTED',
        'REACTION', 'COMMENT', 'REPLY', 'MENTION', 'TAG', 'TAG_REQUEST',
        'REPOST', 'QUOTE', 'MESSAGE', 'MESSAGE_REQUEST', 'MESSAGE_REQUEST_ACCEPTED',
        'COMMUNITY_INVITE', 'COMMUNITY_JOIN_REQUEST', 'COMMUNITY_POST_APPROVED',
        'EVENT_INVITE', 'EVENT_REMINDER', 'EVENT_DISCUSSION', 'PAGE_ACTIVITY', 'CREATOR_UPDATE',
        'SECURITY_ALERT', 'ENFORCEMENT_NOTICE', 'APPEAL_DECIDED',
        'STRIKE_EXPIRED', 'MEDIA_FAILED', 'DATA_REQUEST_READY', 'INVITE_ACCEPTED', 'SYSTEM'
    )) NOT VALID;
