-- ============================================================================
-- V1016 - Notification category: MESSAGE_REQUEST_ACCEPTED
--
-- V1006 wrote the category list ahead of the modules and permitted 'MESSAGE' and
-- 'MESSAGE_REQUEST'. Building `messaging` showed that one of those two is a
-- notification we must never send, and the one we do need is missing:
--
--   'MESSAGE'          - correct and now produced. A deliverable message in a
--                        conversation the recipient is part of.
--
--   'MESSAGE_REQUEST'  - reads as "somebody wants to message you", which is exactly
--                        the notification the message request queue exists NOT to
--                        send. A pending first contact is silent by design: no push,
--                        no badge, no preview until accepted, because notifying the
--                        recipient makes the queue a delivery mechanism and notifying
--                        on decline hands a spammer a retry signal. The value is left
--                        in the constraint (removing it would be a second scan for no
--                        benefit) and NotificationCategory deliberately does not
--                        declare it, so nothing can produce one.
--
--   'MESSAGE_REQUEST_ACCEPTED' - needed, and absent. Goes to the REQUESTER when the
--                        recipient accepts, telling them their messages went through.
--                        One notification for the whole backlog rather than one per
--                        released message.
--
-- Why a new migration rather than editing V1015: V1015 is already applied, and Flyway
-- validates checksums. Editing an applied migration makes every environment that has
-- run it fail to start.
--
-- References:
--   backend/api/.../notifications/api/NotificationCategory.java
--   backend/api/.../messaging/api/MessagingEvents.java (MessageRequestAccepted)
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Widening a CHECK on a partitioned table.
--
-- The constraint lives on the partitioned parent and is inherited by every monthly
-- partition, so it has to be replaced rather than amended.
--
-- Added NOT VALID deliberately. A plain ADD CONSTRAINT takes an ACCESS EXCLUSIVE lock
-- and scans every partition to prove existing rows comply — on the notifications table,
-- which is one of the largest in the system. This change only ADDS a permitted value,
-- so no existing row can possibly violate it: every row that satisfied the old
-- constraint satisfies the new one by construction. NOT VALID skips the scan and is
-- sound precisely because the change is a widening.
--
-- A future NARROWING of this list must not copy this pattern.
-- ---------------------------------------------------------------------------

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
        'STRIKE_EXPIRED', 'MEDIA_FAILED', 'DATA_REQUEST_READY', 'SYSTEM'
    )) NOT VALID;

COMMENT ON COLUMN notifications_notification.category IS
    'Mirrors NotificationCategory. The constraint is deliberately wider than the enum: values are '
    'permitted here before their module exists, and MESSAGE_REQUEST is permitted but must never be '
    'produced (the message request queue is silent by design).';
