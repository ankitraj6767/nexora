-- ============================================================================
-- V1006 - Feed materialisation and notifications
--
-- References:
--   docs/architecture/adr/0005-hybrid-feed-fanout.md
--   docs/security/THREAT_MODEL.md T-19 (notification-based harassment)
-- ============================================================================

-- ---------------------------------------------------------------------------
-- feed_timeline_entry
--
-- The materialised half of the hybrid fan-out. An author below the configured
-- follower threshold has their post written into each eligible follower's
-- timeline; an author above it is served by a bounded pull at read time.
--
-- Pruned to 800 entries per user by TimelinePruneWorker. Nobody scrolls past
-- that, and an unbounded timeline table is a slow-motion outage.
-- ---------------------------------------------------------------------------

CREATE TABLE feed_timeline_entry (
    user_id         uuid        NOT NULL,
    post_id         uuid        NOT NULL,
    -- Denormalised from posts_post. This is a deliberate copy: the feed module owns
    -- this table and builds it from PostCreated events, so hydration does not join
    -- across a module boundary (MODULE_BOUNDARIES.md section 5.3).
    author_id       uuid        NOT NULL,
    post_created_at timestamptz NOT NULL,
    score           real            NULL,
    source          varchar(16) NOT NULL,
    injected_at     timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT feed_timeline_entry_pkey PRIMARY KEY (user_id, post_id),
    CONSTRAINT feed_timeline_entry_source_valid CHECK (source IN (
        'FOLLOW', 'FRIEND', 'COMMUNITY', 'REPOST', 'RECOMMENDED'
    ))
);

COMMENT ON TABLE feed_timeline_entry IS
    'Materialised timelines for authors below the fan-out threshold. Pruned to 800 rows per user.';
COMMENT ON COLUMN feed_timeline_entry.source IS
    'Why this post is here. Aggregated into the feed-composition metric that enforces the >=70% '
    'followed/friend floor in PRD.md section 8.1.';

CREATE INDEX feed_timeline_entry_chronological_idx
    ON feed_timeline_entry (user_id, post_created_at DESC);
CREATE INDEX feed_timeline_entry_ranked_idx
    ON feed_timeline_entry (user_id, score DESC NULLS LAST, post_created_at DESC);

-- Exists solely so that UserBlocked, PostDeleted and UserStateChanged can purge
-- efficiently. A purge that had to scan would make blocking slow, and blocking
-- must be instant.
CREATE INDEX feed_timeline_entry_author_idx ON feed_timeline_entry (author_id);

-- ---------------------------------------------------------------------------
-- feed_pull_author
--
-- The read half. When a followed account is above the fan-out threshold it is
-- recorded here instead of writing into the timeline, and HOME merges a bounded
-- query over these authors with the materialised rows.
--
-- Capped per viewer (default 200, highest-follower-count first) so the merge query
-- stays bounded no matter how many large accounts someone follows.
-- ---------------------------------------------------------------------------

CREATE TABLE feed_pull_author (
    user_id    uuid        NOT NULL,
    author_id  uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT feed_pull_author_pkey PRIMARY KEY (user_id, author_id)
);

CREATE INDEX feed_pull_author_author_idx ON feed_pull_author (author_id);

-- ---------------------------------------------------------------------------
-- feed_seen_marker
--
-- Input to the repetition penalty, and to "you're all caught up". Retained 7 days:
-- beyond that the signal is worthless and the table would dominate write volume.
-- ---------------------------------------------------------------------------

CREATE TABLE feed_seen_marker (
    user_id uuid        NOT NULL,
    post_id uuid        NOT NULL,
    seen_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT feed_seen_marker_pkey PRIMARY KEY (user_id, post_id)
);

CREATE INDEX feed_seen_marker_reaper_idx ON feed_seen_marker (seen_at);

-- ---------------------------------------------------------------------------
-- feed_negative_signal
--
-- "Not interested" and "hide" are first-class signals with visible effect, not
-- silent no-ops (PRD.md P1). Stored separately from mutes because they are
-- content-level and time-decaying rather than a durable relationship choice.
-- ---------------------------------------------------------------------------

CREATE TABLE feed_negative_signal (
    id         uuid        NOT NULL PRIMARY KEY,
    user_id    uuid        NOT NULL,
    signal     varchar(24) NOT NULL,
    post_id    uuid            NULL,
    author_id  uuid            NULL,
    topic_key  varchar(48)     NULL,
    feed_kind  varchar(24)     NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT feed_negative_signal_valid CHECK (signal IN (
        'NOT_INTERESTED', 'HIDE_POST', 'HIDE_AUTHOR', 'HIDE_TOPIC'
    ))
);

CREATE INDEX feed_negative_signal_user_idx ON feed_negative_signal (user_id, created_at DESC);
CREATE INDEX feed_negative_signal_author_idx ON feed_negative_signal (user_id, author_id)
    WHERE author_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Notifications
--
-- Partitioned monthly. Retention is 90 days, so cleanup is a partition drop rather
-- than a delete competing with a high insert rate.
-- ---------------------------------------------------------------------------

CREATE TABLE notifications_notification (
    id            uuid         NOT NULL,
    recipient_id  uuid         NOT NULL,
    category      varchar(32)  NOT NULL,
    -- Null for a system notification (a security alert, an enforcement notice), and
    -- that distinction matters: a user asking "who did this" deserves an honest
    -- "this was us" rather than a fabricated actor.
    actor_id      uuid             NULL,
    -- Groups several actors into one notification ("Ankit and 14 others").
    group_id      uuid             NULL,
    target_type   varchar(24)      NULL,
    target_id     uuid             NULL,
    -- Rendering data only: ids and counts, never a message body or a post body.
    payload       jsonb            NULL,
    read_at       timestamptz      NULL,
    opened_at     timestamptz      NULL,
    created_at    timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT notifications_notification_pkey PRIMARY KEY (id, created_at),
    CONSTRAINT notifications_notification_category_valid CHECK (category IN (
        'FOLLOW', 'FOLLOW_REQUEST', 'FRIEND_REQUEST', 'FRIEND_ACCEPTED',
        'REACTION', 'COMMENT', 'REPLY', 'MENTION', 'TAG', 'TAG_REQUEST',
        'REPOST', 'QUOTE', 'MESSAGE', 'MESSAGE_REQUEST',
        'COMMUNITY_INVITE', 'COMMUNITY_JOIN_REQUEST', 'COMMUNITY_POST_APPROVED',
        'EVENT_INVITE', 'EVENT_REMINDER', 'PAGE_ACTIVITY', 'CREATOR_UPDATE',
        'SECURITY_ALERT', 'ENFORCEMENT_NOTICE', 'APPEAL_DECIDED',
        'STRIKE_EXPIRED', 'MEDIA_FAILED', 'DATA_REQUEST_READY', 'SYSTEM'
    ))
) PARTITION BY RANGE (created_at);

COMMENT ON TABLE notifications_notification IS
    'In-app notifications. Rendering re-evaluates visibility at SEND time, not only at create time, so '
    'a post that became private between the two is not leaked through a notification.';
COMMENT ON COLUMN notifications_notification.payload IS
    'Ids and counts only. Never a message or post body - see THREAT_MODEL.md T-32.';

CREATE INDEX notifications_notification_recipient_idx
    ON notifications_notification (recipient_id, created_at DESC);
CREATE INDEX notifications_notification_unread_idx
    ON notifications_notification (recipient_id, created_at DESC)
    WHERE read_at IS NULL;
CREATE INDEX notifications_notification_category_idx
    ON notifications_notification (recipient_id, category, created_at DESC);
CREATE INDEX notifications_notification_group_idx
    ON notifications_notification (group_id) WHERE group_id IS NOT NULL;

DO $$
DECLARE
    offset_months integer;
BEGIN
    FOR offset_months IN -1..3 LOOP
        PERFORM nexora_ensure_month_partition(
            'notifications_notification',
            (date_trunc('month', now()) + (offset_months || ' month')::interval)::date
        );
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Notification groups
--
-- "Ankit and 14 others liked your post" is one row here with actor_count = 15,
-- rather than 15 notifications. Collapsing at the group level rather than at
-- render time keeps the unread count meaningful.
-- ---------------------------------------------------------------------------

CREATE TABLE notifications_group (
    id           uuid        NOT NULL PRIMARY KEY,
    recipient_id uuid        NOT NULL,
    category     varchar(32) NOT NULL,
    target_type  varchar(24)     NULL,
    target_id    uuid            NULL,
    actor_count  integer     NOT NULL DEFAULT 1,
    -- Up to 3 recent actors, for "Ankit, Priya and 13 others".
    recent_actor_ids uuid[]  NOT NULL DEFAULT '{}',
    read_at      timestamptz     NULL,
    first_at     timestamptz NOT NULL DEFAULT now(),
    last_at      timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT notifications_group_actor_count_positive CHECK (actor_count > 0)
);

-- One open group per (recipient, category, target). A new actor increments it.
CREATE UNIQUE INDEX notifications_group_open_unique
    ON notifications_group (recipient_id, category, target_type, target_id)
    WHERE read_at IS NULL;
CREATE INDEX notifications_group_recipient_idx
    ON notifications_group (recipient_id, last_at DESC);

-- ---------------------------------------------------------------------------
-- Per-pair notification budget
--
-- The anti-harassment control. Max 5 notifications per (actor -> target) per hour
-- and 15 per day. Beyond that, notifications for that pair are dropped: the
-- content still exists and is still reportable, but the target is not pinged 200
-- times (THREAT_MODEL.md T-19).
-- ---------------------------------------------------------------------------

CREATE TABLE notifications_pair_budget (
    actor_id     uuid        NOT NULL,
    target_id    uuid        NOT NULL,
    window_start timestamptz NOT NULL,
    hourly_count smallint    NOT NULL DEFAULT 0,
    daily_count  smallint    NOT NULL DEFAULT 0,
    updated_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT notifications_pair_budget_pkey PRIMARY KEY (actor_id, target_id)
);

COMMENT ON TABLE notifications_pair_budget IS
    'Per-(actor,target) notification caps. Dropping past the cap is deliberate: we do not fabricate a '
    '"delivered" state, and the underlying content stays reportable.';

CREATE INDEX notifications_pair_budget_window_idx ON notifications_pair_budget (window_start);

-- ---------------------------------------------------------------------------
-- Device tokens
--
-- Deleted immediately on a deletion request, which is also what stops all push.
-- Purged 60 days after the last successful send, because a stale token is a
-- guaranteed provider error on every attempt.
-- ---------------------------------------------------------------------------

CREATE TABLE notifications_device_token (
    id             uuid         NOT NULL PRIMARY KEY,
    user_id        uuid         NOT NULL,
    token          varchar(500) NOT NULL,
    provider       varchar(16)  NOT NULL,
    platform       varchar(16)  NOT NULL,
    device_id_hash bytea            NULL,
    app_version    varchar(20)      NULL,
    created_at     timestamptz  NOT NULL DEFAULT now(),
    last_success_at timestamptz     NULL,
    failure_count  smallint     NOT NULL DEFAULT 0,
    disabled_at    timestamptz      NULL,

    CONSTRAINT notifications_device_token_unique UNIQUE (token),
    CONSTRAINT notifications_device_token_provider_valid CHECK (provider IN ('FCM', 'APNS')),
    CONSTRAINT notifications_device_token_platform_valid CHECK (platform IN ('android', 'ios'))
);

CREATE INDEX notifications_device_token_user_idx ON notifications_device_token (user_id)
    WHERE disabled_at IS NULL;
CREATE INDEX notifications_device_token_stale_idx ON notifications_device_token (last_success_at)
    WHERE disabled_at IS NULL;

-- ---------------------------------------------------------------------------
-- Delivery attempts
--
-- Retried with backoff and dead-lettered. The in-app badge stays correct even when
-- push is entirely down, which is what makes a push outage a degradation rather
-- than an outage.
-- ---------------------------------------------------------------------------

CREATE TABLE notifications_delivery (
    id              uuid        NOT NULL PRIMARY KEY,
    notification_id uuid        NOT NULL,
    recipient_id    uuid        NOT NULL,
    channel         varchar(16) NOT NULL,
    status          varchar(16) NOT NULL DEFAULT 'PENDING',
    provider_ref    varchar(200)    NULL,
    error_code      varchar(64)     NULL,
    attempts        smallint    NOT NULL DEFAULT 0,
    next_attempt_at timestamptz     NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    delivered_at    timestamptz     NULL,

    CONSTRAINT notifications_delivery_channel_valid
        CHECK (channel IN ('IN_APP', 'PUSH', 'EMAIL', 'SMS')),
    CONSTRAINT notifications_delivery_status_valid CHECK (status IN (
        'PENDING', 'SENT', 'DELIVERED', 'FAILED', 'SUPPRESSED', 'DEAD_LETTERED'
    ))
);

COMMENT ON COLUMN notifications_delivery.status IS
    'SUPPRESSED means we deliberately did not send (blocked, muted, pair budget, quiet hours). '
    'Distinguished from FAILED so a support question has a truthful answer.';

CREATE INDEX notifications_delivery_pending_idx
    ON notifications_delivery (next_attempt_at)
    WHERE status = 'PENDING';
CREATE INDEX notifications_delivery_notification_idx
    ON notifications_delivery (notification_id);
CREATE INDEX notifications_delivery_recipient_idx
    ON notifications_delivery (recipient_id, created_at DESC);
