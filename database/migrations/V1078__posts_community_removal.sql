-- =============================================================================
-- V1078 — Community moderators remove published posts; COMMUNITY_POST_REMOVED.
-- =============================================================================
-- DELETE /api/v1/communities/{communityId}/posts/{postId} lets a community's
-- moderators (and its owner) take a PUBLISHED post out of their community. Until
-- now they could only approve or reject a PENDING_APPROVAL post, and
-- DELETE /posts/{id} is the author's.
--
-- 1. posts_post.community_removed_at / community_removal_reason
--    A removal is not a delete: the author keeps the post and is told it was
--    "removed by community moderators". It rides on archived_at (V1060), which the
--    service sets in the same write, so every existing rule that hides an archived
--    post — PostVisibility's container stage, the archived_at IS NULL predicate in
--    every listing query, the feed purge and the search removal — hides a removed
--    one too, with no second predicate to forget. These two columns say *why* it
--    is hidden, and they are what makes the hiding permanent: the author cannot
--    unarchive a removed post (PostService.unarchive refuses; the CHECK below
--    refuses too).
--
--    The reason is a closed set (posts.api.CommunityRemovalReason) because the
--    author is shown it. The moderator's optional free-text note is written to
--    communities_moderation_log.reason for co-moderators only, never here.
--
--    Who removed it is not stored on the post: communities_moderation_log already
--    records the actor (action POST_REMOVED — a varchar with no CHECK, so no change
--    there), and the author is never told which moderator it was.
--
--    Both CHECKs are added NOT VALID: every existing row has both columns NULL and
--    satisfies them trivially, so the full scan of posts_post a validated ADD takes
--    would prove nothing. They are enforced for every write from here on.
--
-- 2. notifications_notification_category_valid gains COMMUNITY_POST_REMOVED,
--    widened NOT VALID for the reason V1016 gives (see V1075). The author is told,
--    with no actor (Notify.system) and the post as the target.
--    nexora_default_notification_preferences() is not redefined: a category missing
--    from the stored JSON falls back to NotificationPreferences' defaults (in-app
--    and push on, email off) — V1042's reasoning. notifications_group has no
--    category constraint.
--
-- No table is created, so the grants from V1050 are unaffected.
--
-- References:
--   backend/api/.../posts/domain/CommunityPostRemovalService.java
--   backend/api/.../posts/api/PostEvents.java (PostRemovedByCommunity)
--   backend/api/.../notifications/api/NotificationCategory.java
-- =============================================================================

ALTER TABLE posts_post
    ADD COLUMN IF NOT EXISTS community_removed_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS community_removal_reason varchar(24) NULL;

ALTER TABLE posts_post
    ADD CONSTRAINT posts_post_community_removal_reason_valid CHECK (
        community_removal_reason IS NULL
        OR community_removal_reason IN ('BREAKS_RULES', 'OFF_TOPIC', 'SPAM', 'HARASSMENT', 'OTHER')
    ) NOT VALID;

-- A removal has a time and a reason together, belongs to a community post, and
-- keeps the post archived for as long as it stands.
ALTER TABLE posts_post
    ADD CONSTRAINT posts_post_community_removal_consistent CHECK (
        (community_removed_at IS NULL) = (community_removal_reason IS NULL)
        AND (community_removed_at IS NULL OR (community_id IS NOT NULL AND archived_at IS NOT NULL))
    ) NOT VALID;

COMMENT ON COLUMN posts_post.community_removed_at IS
    'When a community moderator removed this published post from its community; NULL otherwise. Always set '
    'with archived_at, so the post is readable by its author alone. V1078.';
COMMENT ON COLUMN posts_post.community_removal_reason IS
    'Why it was removed, from a closed set shown to the author. The moderator''s note is in '
    'communities_moderation_log, never here. V1078.';

ALTER TABLE notifications_notification
    DROP CONSTRAINT notifications_notification_category_valid;
ALTER TABLE notifications_notification
    ADD CONSTRAINT notifications_notification_category_valid CHECK (category IN (
        'FOLLOW', 'FOLLOW_REQUEST', 'FRIEND_REQUEST', 'FRIEND_ACCEPTED',
        'REACTION', 'COMMENT', 'REPLY', 'MENTION', 'TAG', 'TAG_REQUEST',
        'REPOST', 'QUOTE', 'MESSAGE', 'MESSAGE_REQUEST', 'MESSAGE_REQUEST_ACCEPTED',
        'COMMUNITY_INVITE', 'COMMUNITY_JOIN_REQUEST', 'COMMUNITY_POST_APPROVED', 'COMMUNITY_POST_REMOVED',
        'EVENT_INVITE', 'EVENT_REMINDER', 'EVENT_DISCUSSION', 'PAGE_ACTIVITY', 'CREATOR_UPDATE',
        'SECURITY_ALERT', 'ENFORCEMENT_NOTICE', 'APPEAL_DECIDED',
        'STRIKE_EXPIRED', 'MEDIA_FAILED', 'DATA_REQUEST_READY', 'INVITE_ACCEPTED', 'SYSTEM'
    )) NOT VALID;
