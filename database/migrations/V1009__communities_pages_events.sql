-- ============================================================================
-- V1009 - Communities, pages, events
--
-- "groups" is not a separate module: a group IS a community. One authorization
-- surface, one table set, one set of moderation semantics
-- (docs/architecture/CANONICAL_DECISIONS.md section 4).
-- ============================================================================

CREATE TABLE communities_community (
    id                    uuid         NOT NULL PRIMARY KEY,
    slug                  varchar(60)  NOT NULL,
    name                  varchar(120) NOT NULL,
    description           varchar(2000)    NULL,
    -- PUBLIC: anyone reads. RESTRICTED: metadata public, content members-only.
    -- PRIVATE: undiscoverable; guessing the slug returns 404, not "private".
    visibility            varchar(16)  NOT NULL DEFAULT 'PUBLIC',
    category              varchar(48)      NULL,
    avatar_media_id       uuid             NULL,
    cover_media_id        uuid             NULL,
    owner_id              uuid         NOT NULL,

    member_count          integer      NOT NULL DEFAULT 0,
    post_count            integer      NOT NULL DEFAULT 0,

    -- Set at creation, not bolted on later: a community without an approval decision
    -- and without rules is a community that will need moderation it cannot do.
    approval_required     boolean      NOT NULL DEFAULT false,
    post_approval_required boolean     NOT NULL DEFAULT false,
    member_invite_enabled boolean      NOT NULL DEFAULT true,

    quarantined_at        timestamptz      NULL,
    quarantine_case_id    uuid             NULL,

    search_vector         tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('simple', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('simple', coalesce(description, '')), 'C')
    ) STORED,

    created_at            timestamptz  NOT NULL DEFAULT now(),
    updated_at            timestamptz  NOT NULL DEFAULT now(),
    deleted_at            timestamptz      NULL,

    CONSTRAINT communities_community_slug_unique UNIQUE (slug),
    CONSTRAINT communities_community_slug_format CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$'),
    CONSTRAINT communities_community_visibility_valid
        CHECK (visibility IN ('PUBLIC', 'RESTRICTED', 'PRIVATE')),
    CONSTRAINT communities_community_counters_non_negative
        CHECK (member_count >= 0 AND post_count >= 0)
);

CREATE TRIGGER communities_community_touch
    BEFORE UPDATE ON communities_community
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE INDEX communities_community_discoverable_idx
    ON communities_community (member_count DESC, created_at DESC)
    WHERE deleted_at IS NULL AND quarantined_at IS NULL AND visibility = 'PUBLIC';
CREATE INDEX communities_community_owner_idx ON communities_community (owner_id);
CREATE INDEX communities_community_search_idx ON communities_community USING gin (search_vector)
    WHERE visibility <> 'PRIVATE';
CREATE INDEX communities_community_slug_trgm_idx
    ON communities_community USING gin (slug gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- Membership
--
-- community_role is CONTAINER-SCOPED authority, not a platform role. A community
-- moderator can act only inside that community and can never see platform-level
-- user data (RBAC_MATRIX.md section 5.4).
-- ---------------------------------------------------------------------------

CREATE TABLE communities_membership (
    community_id   uuid        NOT NULL REFERENCES communities_community(id) ON DELETE CASCADE,
    user_id        uuid        NOT NULL,
    community_role varchar(16) NOT NULL DEFAULT 'MEMBER',
    status         varchar(16) NOT NULL DEFAULT 'ACTIVE',
    joined_at      timestamptz NOT NULL DEFAULT now(),
    left_at        timestamptz     NULL,
    invited_by     uuid            NULL,

    CONSTRAINT communities_membership_pkey PRIMARY KEY (community_id, user_id),
    CONSTRAINT communities_membership_role_valid
        CHECK (community_role IN ('MEMBER', 'MODERATOR', 'OWNER')),
    CONSTRAINT communities_membership_status_valid
        CHECK (status IN ('ACTIVE', 'LEFT', 'REMOVED'))
);

COMMENT ON COLUMN communities_membership.community_role IS
    'Container-scoped authority. Grants nothing outside this community.';

CREATE INDEX communities_membership_user_idx ON communities_membership (user_id)
    WHERE status = 'ACTIVE';
CREATE INDEX communities_membership_moderators_idx ON communities_membership (community_id)
    WHERE status = 'ACTIVE' AND community_role IN ('MODERATOR', 'OWNER');
CREATE INDEX communities_membership_roster_idx
    ON communities_membership (community_id, joined_at DESC) WHERE status = 'ACTIVE';

CREATE TABLE communities_join_request (
    id           uuid         NOT NULL PRIMARY KEY,
    community_id uuid         NOT NULL REFERENCES communities_community(id) ON DELETE CASCADE,
    user_id      uuid         NOT NULL,
    message      varchar(500)     NULL,
    state        varchar(16)  NOT NULL DEFAULT 'PENDING',
    decided_by   uuid             NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),
    decided_at   timestamptz      NULL,

    CONSTRAINT communities_join_request_state_valid
        CHECK (state IN ('PENDING', 'APPROVED', 'DENIED', 'CANCELLED'))
);

CREATE UNIQUE INDEX communities_join_request_pending_unique
    ON communities_join_request (community_id, user_id) WHERE state = 'PENDING';
CREATE INDEX communities_join_request_queue_idx
    ON communities_join_request (community_id, created_at) WHERE state = 'PENDING';

CREATE TABLE communities_rule (
    id           uuid         NOT NULL PRIMARY KEY,
    community_id uuid         NOT NULL REFERENCES communities_community(id) ON DELETE CASCADE,
    sort_order   smallint     NOT NULL DEFAULT 0,
    title        varchar(160) NOT NULL,
    description  varchar(1000)    NULL,
    created_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX communities_rule_community_idx ON communities_rule (community_id, sort_order);

CREATE TABLE communities_ban (
    community_id uuid         NOT NULL REFERENCES communities_community(id) ON DELETE CASCADE,
    user_id      uuid         NOT NULL,
    reason       varchar(500)     NULL,
    banned_by    uuid         NOT NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),
    expires_at   timestamptz      NULL,

    CONSTRAINT communities_ban_pkey PRIMARY KEY (community_id, user_id)
);

-- expires_at is indexed rather than used in the predicate: an index predicate must be
-- IMMUTABLE and now() is not. NotBannedFromCommunity filters on it at query time.
CREATE INDEX communities_ban_active_idx
    ON communities_ban (community_id, user_id, expires_at);

CREATE TABLE communities_announcement (
    id           uuid         NOT NULL PRIMARY KEY,
    community_id uuid         NOT NULL REFERENCES communities_community(id) ON DELETE CASCADE,
    post_id      uuid             NULL,
    body         varchar(2000) NOT NULL,
    created_by   uuid         NOT NULL,
    pinned_until timestamptz      NULL,
    created_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX communities_announcement_community_idx
    ON communities_announcement (community_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Community moderation log
--
-- Visible to all of the community's moderators. Without it, co-moderators
-- duplicate work and members accuse them of acting arbitrarily.
-- ---------------------------------------------------------------------------

CREATE TABLE communities_moderation_log (
    id           uuid         NOT NULL PRIMARY KEY,
    community_id uuid         NOT NULL REFERENCES communities_community(id) ON DELETE CASCADE,
    actor_id     uuid         NOT NULL,
    action       varchar(48)  NOT NULL,
    target_type  varchar(24)      NULL,
    target_id    uuid             NULL,
    reason       varchar(500)     NULL,
    created_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX communities_moderation_log_community_idx
    ON communities_moderation_log (community_id, created_at DESC);

CREATE TABLE communities_invite (
    id           uuid         NOT NULL PRIMARY KEY,
    community_id uuid         NOT NULL REFERENCES communities_community(id) ON DELETE CASCADE,
    inviter_id   uuid         NOT NULL,
    invitee_id   uuid         NOT NULL,
    state        varchar(16)  NOT NULL DEFAULT 'PENDING',
    created_at   timestamptz  NOT NULL DEFAULT now(),
    decided_at   timestamptz      NULL,

    CONSTRAINT communities_invite_unique UNIQUE (community_id, invitee_id),
    CONSTRAINT communities_invite_state_valid
        CHECK (state IN ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED'))
);

CREATE INDEX communities_invite_invitee_idx ON communities_invite (invitee_id, created_at DESC)
    WHERE state = 'PENDING';

-- ============================================================================
-- Pages
-- ============================================================================

CREATE TABLE pages_page (
    id              uuid         NOT NULL PRIMARY KEY,
    slug            varchar(60)  NOT NULL,
    name            varchar(120) NOT NULL,
    category        varchar(48)  NOT NULL,
    description     varchar(2000)    NULL,
    -- Owning account. A page is a surface of a real account, not a separate login
    -- with separate credentials (PRD.md section 7, LinkedIn row).
    owner_user_id   uuid         NOT NULL,
    avatar_media_id uuid             NULL,
    cover_media_id  uuid             NULL,

    contact_email   varchar(320)     NULL,
    contact_phone   varchar(20)      NULL,
    website_url     varchar(500)     NULL,
    cta_type        varchar(32)      NULL,
    cta_url         varchar(500)     NULL,

    state           varchar(16)  NOT NULL DEFAULT 'DRAFT',
    is_verified     boolean      NOT NULL DEFAULT false,
    follower_count  integer      NOT NULL DEFAULT 0,

    search_vector   tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('simple', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('simple', coalesce(description, '')), 'C')
    ) STORED,

    created_at      timestamptz  NOT NULL DEFAULT now(),
    updated_at      timestamptz  NOT NULL DEFAULT now(),
    deleted_at      timestamptz      NULL,

    CONSTRAINT pages_page_slug_unique UNIQUE (slug),
    CONSTRAINT pages_page_slug_format CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$'),
    CONSTRAINT pages_page_state_valid CHECK (state IN ('DRAFT', 'PUBLISHED', 'UNPUBLISHED'))
);

CREATE TRIGGER pages_page_touch
    BEFORE UPDATE ON pages_page
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE INDEX pages_page_owner_idx ON pages_page (owner_user_id) WHERE deleted_at IS NULL;
CREATE INDEX pages_page_published_idx ON pages_page (category, follower_count DESC)
    WHERE state = 'PUBLISHED' AND deleted_at IS NULL;
CREATE INDEX pages_page_search_idx ON pages_page USING gin (search_vector)
    WHERE state = 'PUBLISHED';

CREATE TABLE pages_role (
    page_id    uuid        NOT NULL REFERENCES pages_page(id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL,
    role       varchar(16) NOT NULL,
    granted_by uuid            NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT pages_role_pkey PRIMARY KEY (page_id, user_id),
    CONSTRAINT pages_role_valid CHECK (role IN ('ADMIN', 'EDITOR', 'ANALYST'))
);

CREATE INDEX pages_role_user_idx ON pages_role (user_id);

CREATE TABLE pages_follower (
    page_id    uuid        NOT NULL REFERENCES pages_page(id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT pages_follower_pkey PRIMARY KEY (page_id, user_id)
);

CREATE INDEX pages_follower_user_idx ON pages_follower (user_id, created_at DESC);

CREATE TABLE pages_verification_request (
    id          uuid         NOT NULL PRIMARY KEY,
    page_id     uuid         NOT NULL REFERENCES pages_page(id) ON DELETE CASCADE,
    requested_by uuid        NOT NULL,
    evidence_refs jsonb          NULL,
    state       varchar(16)  NOT NULL DEFAULT 'PENDING',
    decided_by  uuid             NULL,
    decision_note varchar(1000)  NULL,
    created_at  timestamptz  NOT NULL DEFAULT now(),
    decided_at  timestamptz      NULL,

    CONSTRAINT pages_verification_request_state_valid
        CHECK (state IN ('PENDING', 'APPROVED', 'REJECTED'))
);

CREATE INDEX pages_verification_request_queue_idx
    ON pages_verification_request (created_at) WHERE state = 'PENDING';

-- ============================================================================
-- Events
-- ============================================================================

CREATE TABLE events_event (
    id            uuid         NOT NULL PRIMARY KEY,
    host_id       uuid         NOT NULL,
    community_id  uuid             NULL,
    page_id       uuid             NULL,

    title         varchar(160) NOT NULL,
    description   varchar(5000)    NULL,
    visibility    varchar(16)  NOT NULL DEFAULT 'PUBLIC',
    cover_media_id uuid            NULL,

    starts_at     timestamptz  NOT NULL,
    ends_at       timestamptz      NULL,
    -- The event's own timezone, so "7pm" means 7pm where the event is, regardless of
    -- where an attendee is reading from.
    timezone      varchar(64)  NOT NULL DEFAULT 'Asia/Kolkata',

    is_online     boolean      NOT NULL DEFAULT false,
    online_url    varchar(500)     NULL,
    location_name varchar(200)     NULL,
    location_lat  numeric(8, 3)    NULL,
    location_lon  numeric(8, 3)    NULL,

    going_count      integer   NOT NULL DEFAULT 0,
    interested_count integer   NOT NULL DEFAULT 0,

    state         varchar(16)  NOT NULL DEFAULT 'SCHEDULED',
    cancel_reason varchar(500)     NULL,

    created_at    timestamptz  NOT NULL DEFAULT now(),
    updated_at    timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT events_event_visibility_valid CHECK (visibility IN (
        'PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'COMMUNITY', 'PRIVATE'
    )),
    CONSTRAINT events_event_state_valid CHECK (state IN ('SCHEDULED', 'CANCELLED', 'COMPLETED')),
    CONSTRAINT events_event_ends_after_starts CHECK (ends_at IS NULL OR ends_at > starts_at),
    CONSTRAINT events_event_online_pair CHECK (NOT is_online OR online_url IS NOT NULL)
);

CREATE TRIGGER events_event_touch
    BEFORE UPDATE ON events_event
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE INDEX events_event_upcoming_idx ON events_event (starts_at)
    WHERE state = 'SCHEDULED' AND visibility = 'PUBLIC';
CREATE INDEX events_event_host_idx ON events_event (host_id, starts_at DESC);
CREATE INDEX events_event_community_idx ON events_event (community_id, starts_at)
    WHERE community_id IS NOT NULL;

CREATE TABLE events_cohost (
    event_id   uuid        NOT NULL REFERENCES events_event(id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT events_cohost_pkey PRIMARY KEY (event_id, user_id)
);

CREATE TABLE events_attendee (
    event_id   uuid        NOT NULL REFERENCES events_event(id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL,
    status     varchar(16) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT events_attendee_pkey PRIMARY KEY (event_id, user_id),
    CONSTRAINT events_attendee_status_valid
        CHECK (status IN ('GOING', 'INTERESTED', 'NOT_GOING'))
);

CREATE INDEX events_attendee_user_idx ON events_attendee (user_id, created_at DESC);
CREATE INDEX events_attendee_going_idx ON events_attendee (event_id)
    WHERE status = 'GOING';

CREATE TABLE events_invite (
    event_id   uuid        NOT NULL REFERENCES events_event(id) ON DELETE CASCADE,
    invitee_id uuid        NOT NULL,
    inviter_id uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT events_invite_pkey PRIMARY KEY (event_id, invitee_id)
);

CREATE INDEX events_invite_invitee_idx ON events_invite (invitee_id, created_at DESC);

CREATE TABLE events_reminder (
    id           uuid        NOT NULL PRIMARY KEY,
    event_id     uuid        NOT NULL REFERENCES events_event(id) ON DELETE CASCADE,
    user_id      uuid        NOT NULL,
    lead_minutes integer     NOT NULL,
    due_at       timestamptz NOT NULL,
    sent_at      timestamptz     NULL,

    CONSTRAINT events_reminder_unique UNIQUE (event_id, user_id, lead_minutes)
);

CREATE INDEX events_reminder_due_idx ON events_reminder (due_at) WHERE sent_at IS NULL;
