-- ============================================================================
-- V1005 - Media, posts, comments, reactions
--
-- References:
--   docs/database/ERD.md sections 4, 5
--   docs/architecture/adr/0004-signed-url-media-pipeline.md
--   docs/security/THREAT_MODEL.md T-06, T-08, T-10, T-12, T-21, T-31
-- ============================================================================

-- ---------------------------------------------------------------------------
-- media_asset
--
-- Lifecycle: PENDING -> UPLOADED -> PROCESSING -> READY, or FAILED / REJECTED.
-- The states are real and surfaced to the user, because "your video is still
-- processing, about 40 seconds left" is honest and a spinner that never resolves
-- is not.
-- ---------------------------------------------------------------------------

CREATE TABLE media_asset (
    id               uuid         NOT NULL PRIMARY KEY,
    owner_id         uuid         NOT NULL,
    kind             varchar(16)  NOT NULL,
    status           varchar(16)  NOT NULL DEFAULT 'PENDING',

    -- {ownerId}/{mediaId}/original.{ext} - generated server-side. The client never
    -- chooses a key, which is what prevents writing outside one's own prefix (T-10).
    storage_key      varchar(500) NOT NULL,
    content_type     varchar(100) NOT NULL,
    byte_size        bigint           NULL,

    width            integer          NULL,
    height           integer          NULL,
    duration_ms      integer          NULL,

    -- Exact-duplicate detection and known-bad matching.
    sha256           bytea            NULL,
    -- Computed and stored, but NO matching runs against it yet. Stored now so the
    -- capability exists later; we do not claim perceptual matching we do not do
    -- (MODERATION_SYSTEM.md section 1.3).
    perceptual_hash  bytea            NULL,
    -- 20-byte gradient placeholder. The reason a feed on a slow connection shows
    -- shapes instead of grey rectangles.
    blurhash         varchar(64)      NULL,

    alt_text         varchar(1000)    NULL,
    rejection_reason varchar(64)      NULL,
    processing_error varchar(500)      NULL,

    -- Set once the asset is attached to content. An unattached asset older than
    -- 24 hours is an orphan and is reaped.
    attached_to_type varchar(24)      NULL,
    attached_to_id   uuid             NULL,

    created_at       timestamptz  NOT NULL DEFAULT now(),
    uploaded_at      timestamptz      NULL,
    ready_at         timestamptz      NULL,
    deleted_at       timestamptz      NULL,

    CONSTRAINT media_asset_storage_key_unique UNIQUE (storage_key),
    CONSTRAINT media_asset_kind_valid
        CHECK (kind IN ('IMAGE', 'VIDEO', 'GIF', 'AUDIO', 'DOCUMENT')),
    CONSTRAINT media_asset_status_valid CHECK (status IN (
        'PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED'
    )),
    CONSTRAINT media_asset_attachment_pair CHECK (
        (attached_to_type IS NULL) = (attached_to_id IS NULL)
    ),
    -- Pixel-count ceiling, checked here as well as in the worker. A 64000x64000 PNG
    -- decodes to about 12 GiB (THREAT_MODEL.md T-21).
    CONSTRAINT media_asset_dimensions_sane CHECK (
        (width IS NULL OR (width > 0 AND width <= 12000))
        AND (height IS NULL OR (height > 0 AND height <= 12000))
    )
);

COMMENT ON TABLE media_asset IS
    'Media lifecycle. Bytes never transit the API: upload is a presigned PUT direct to storage, read '
    'is a short-lived signed URL. See adr/0004.';
COMMENT ON COLUMN media_asset.perceptual_hash IS
    'Computed and stored. NOT matched against anything today - see MODERATION_SYSTEM.md section 1.3.';

CREATE INDEX media_asset_owner_idx ON media_asset (owner_id, created_at DESC)
    WHERE deleted_at IS NULL;
-- The media worker's queue.
CREATE INDEX media_asset_pipeline_idx ON media_asset (created_at)
    WHERE status IN ('UPLOADED', 'PROCESSING');
CREATE INDEX media_asset_attachment_idx ON media_asset (attached_to_type, attached_to_id)
    WHERE attached_to_id IS NOT NULL;
CREATE INDEX media_asset_sha256_idx ON media_asset (sha256) WHERE sha256 IS NOT NULL;
-- Orphan reaper: a ticket issued, bytes possibly uploaded, never attached.
CREATE INDEX media_asset_orphan_idx ON media_asset (created_at)
    WHERE attached_to_id IS NULL AND deleted_at IS NULL;

CREATE TABLE media_variant (
    id           uuid         NOT NULL PRIMARY KEY,
    asset_id     uuid         NOT NULL REFERENCES media_asset(id) ON DELETE CASCADE,
    variant      varchar(16)  NOT NULL,
    storage_key  varchar(500) NOT NULL,
    content_type varchar(100) NOT NULL,
    byte_size    bigint           NULL,
    width        integer          NULL,
    height       integer          NULL,
    bitrate_kbps integer          NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT media_variant_unique UNIQUE (asset_id, variant, content_type),
    CONSTRAINT media_variant_valid CHECK (variant IN (
        'THUMB', 'SMALL', 'MEDIUM', 'LARGE', 'ORIGINAL', 'POSTER',
        'HLS_360', 'HLS_480', 'HLS_720', 'HLS_1080'
    ))
);

COMMENT ON TABLE media_variant IS
    'Derived renditions. A client requests the variant matching its slot size - serving a 2048px '
    'image into a 360px slot is a data bill, not a feature.';

CREATE INDEX media_variant_asset_idx ON media_variant (asset_id);

CREATE TABLE media_upload_ticket (
    id                    uuid         NOT NULL PRIMARY KEY,
    asset_id              uuid         NOT NULL REFERENCES media_asset(id) ON DELETE CASCADE,
    owner_id              uuid         NOT NULL,
    declared_content_type varchar(100) NOT NULL,
    declared_byte_size    bigint       NOT NULL,
    storage_key           varchar(500) NOT NULL,
    created_at            timestamptz  NOT NULL DEFAULT now(),
    expires_at            timestamptz  NOT NULL,
    consumed_at           timestamptz      NULL
);

COMMENT ON COLUMN media_upload_ticket.declared_byte_size IS
    'Pinned into the presigned PUT as an exact Content-Length condition, so a ticket for a 2 MiB '
    'image cannot be used to upload 2 GiB.';

CREATE INDEX media_upload_ticket_asset_idx ON media_upload_ticket (asset_id);
CREATE INDEX media_upload_ticket_expiry_idx ON media_upload_ticket (expires_at)
    WHERE consumed_at IS NULL;

-- ---------------------------------------------------------------------------
-- posts_post
-- ---------------------------------------------------------------------------

CREATE TABLE posts_post (
    id               uuid         NOT NULL PRIMARY KEY,
    author_id        uuid         NOT NULL,
    -- Set when publishing as a page rather than as a person.
    author_page_id   uuid             NULL,
    community_id     uuid             NULL,

    kind             varchar(16)  NOT NULL DEFAULT 'TEXT',
    -- PLAIN TEXT. Never HTML. Entities are stored as offsets in posts_entity, which
    -- is what makes stored XSS structurally impossible (THREAT_MODEL.md section 7.11).
    body             varchar(5000)    NULL,

    audience         varchar(16)  NOT NULL DEFAULT 'FOLLOWERS',
    -- Author-controlled reply scope, set at compose time. The highest-leverage
    -- safety control we can ship in v1, because most harassment arrives via replies.
    reply_settings   varchar(16)  NOT NULL DEFAULT 'EVERYONE',
    allow_reshare    boolean      NOT NULL DEFAULT true,

    original_post_id uuid             NULL REFERENCES posts_post(id) ON DELETE SET NULL,
    state            varchar(16)  NOT NULL DEFAULT 'PUBLISHED',
    scheduled_for    timestamptz      NULL,

    location_name    varchar(160)     NULL,
    -- Rounded to 3 decimal places (about 110 m) in application code. A post must
    -- never reveal a precise home address.
    location_lat     numeric(8, 3)    NULL,
    location_lon     numeric(8, 3)    NULL,
    feeling          varchar(40)      NULL,
    language         varchar(10)      NULL,

    reaction_count   integer      NOT NULL DEFAULT 0,
    comment_count    integer      NOT NULL DEFAULT 0,
    share_count      integer      NOT NULL DEFAULT 0,
    impression_count bigint       NOT NULL DEFAULT 0,

    search_vector    tsvector GENERATED ALWAYS AS
        (to_tsvector('simple', coalesce(body, ''))) STORED,
    -- 64-bit SimHash for near-duplicate detection across accounts.
    simhash          bigint           NULL,

    edited_at        timestamptz      NULL,
    created_at       timestamptz  NOT NULL DEFAULT now(),
    updated_at       timestamptz  NOT NULL DEFAULT now(),
    -- Soft delete: content must survive the appeal window so a successful appeal can
    -- actually restore something (MODERATION_SYSTEM.md section 7.1).
    deleted_at       timestamptz      NULL,

    CONSTRAINT posts_post_kind_valid CHECK (kind IN (
        'TEXT', 'IMAGE', 'GALLERY', 'VIDEO', 'GIF', 'POLL', 'LINK',
        'REPOST', 'QUOTE', 'SHORT_VIDEO'
    )),
    CONSTRAINT posts_post_audience_valid CHECK (audience IN (
        'PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'
    )),
    CONSTRAINT posts_post_reply_settings_valid CHECK (reply_settings IN (
        'EVERYONE', 'FOLLOWERS', 'FRIENDS', 'MENTIONED', 'NO_ONE'
    )),
    CONSTRAINT posts_post_state_valid CHECK (state IN (
        'DRAFT', 'AWAITING_MEDIA', 'PUBLISHED', 'SCHEDULED'
    )),
    CONSTRAINT posts_post_counters_non_negative CHECK (
        reaction_count >= 0 AND comment_count >= 0 AND share_count >= 0
    ),
    -- A repost must reference something; an original must not reference itself.
    CONSTRAINT posts_post_repost_target CHECK (
        (kind IN ('REPOST', 'QUOTE')) = (original_post_id IS NOT NULL)
    ),
    CONSTRAINT posts_post_no_self_repost CHECK (original_post_id IS DISTINCT FROM id),
    CONSTRAINT posts_post_scheduled_pair CHECK (
        (state = 'SCHEDULED') = (scheduled_for IS NOT NULL)
    )
);

COMMENT ON COLUMN posts_post.body IS
    'Plain text only. Mentions, hashtags and links live in posts_entity as code-point offsets.';
COMMENT ON COLUMN posts_post.reply_settings IS
    'Author-controlled reply scope. Most harassment arrives through replies, so this is set at '
    'compose time rather than buried in settings.';

CREATE TRIGGER posts_post_touch
    BEFORE UPDATE ON posts_post
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

-- Every index below is partial on exactly the predicate every read uses. That
-- keeps them far smaller than the table and keeps deleted rows off the hot path.
CREATE INDEX posts_post_author_timeline_idx
    ON posts_post (author_id, created_at DESC)
    WHERE deleted_at IS NULL AND state = 'PUBLISHED';

CREATE INDEX posts_post_community_feed_idx
    ON posts_post (community_id, created_at DESC)
    WHERE deleted_at IS NULL AND state = 'PUBLISHED' AND community_id IS NOT NULL;

-- Discover / anonymous reads only ever see PUBLIC.
CREATE INDEX posts_post_public_recent_idx
    ON posts_post (created_at DESC)
    WHERE deleted_at IS NULL AND state = 'PUBLISHED' AND audience = 'PUBLIC';

CREATE INDEX posts_post_page_idx
    ON posts_post (author_page_id, created_at DESC)
    WHERE author_page_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX posts_post_original_idx ON posts_post (original_post_id)
    WHERE original_post_id IS NOT NULL;

CREATE INDEX posts_post_scheduled_idx ON posts_post (scheduled_for)
    WHERE state = 'SCHEDULED';

-- Publishes a post whose media finished processing.
CREATE INDEX posts_post_awaiting_media_idx ON posts_post (created_at)
    WHERE state = 'AWAITING_MEDIA';

CREATE INDEX posts_post_search_idx ON posts_post USING gin (search_vector);
CREATE INDEX posts_post_simhash_idx ON posts_post (simhash) WHERE simhash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Post media (ordered)
-- ---------------------------------------------------------------------------

CREATE TABLE posts_media (
    post_id        uuid     NOT NULL REFERENCES posts_post(id) ON DELETE CASCADE,
    media_asset_id uuid     NOT NULL,
    sort_order     smallint NOT NULL DEFAULT 0,

    CONSTRAINT posts_media_pkey PRIMARY KEY (post_id, media_asset_id)
);

CREATE INDEX posts_media_post_order_idx ON posts_media (post_id, sort_order);
CREATE INDEX posts_media_asset_idx ON posts_media (media_asset_id);

-- ---------------------------------------------------------------------------
-- Entities
--
-- Offsets over plain text, in CODE POINTS - not UTF-16 units. Our first market
-- mixes Devanagari, Latin and emoji in one sentence, and a UTF-16 offset silently
-- splits a surrogate pair.
-- ---------------------------------------------------------------------------

CREATE TABLE posts_entity (
    id             uuid         NOT NULL PRIMARY KEY,
    post_id        uuid         NOT NULL REFERENCES posts_post(id) ON DELETE CASCADE,
    kind           varchar(16)  NOT NULL,
    offset_start   integer      NOT NULL,
    offset_end     integer      NOT NULL,
    -- Resolved mention target. Null when the handle did not resolve, or when the
    -- target's privacy settings declined the mention - in which case the text stays
    -- as plain text and generates no notification.
    target_user_id uuid             NULL,
    hashtag        varchar(100)     NULL,
    url            varchar(2048)    NULL,
    resolved       boolean      NOT NULL DEFAULT false,

    CONSTRAINT posts_entity_kind_valid
        CHECK (kind IN ('MENTION', 'HASHTAG', 'LINK', 'CASHTAG')),
    CONSTRAINT posts_entity_offsets_sane CHECK (offset_end > offset_start AND offset_start >= 0)
);

CREATE INDEX posts_entity_post_idx ON posts_entity (post_id, offset_start);
CREATE INDEX posts_entity_mention_idx ON posts_entity (target_user_id)
    WHERE kind = 'MENTION' AND target_user_id IS NOT NULL;
CREATE INDEX posts_entity_hashtag_idx ON posts_entity (hashtag, post_id)
    WHERE kind = 'HASHTAG';

-- ---------------------------------------------------------------------------
-- Custom audience
--
-- Backs audience = 'CUSTOM': an explicit per-post list.
-- ---------------------------------------------------------------------------

CREATE TABLE posts_custom_audience_member (
    post_id uuid NOT NULL REFERENCES posts_post(id) ON DELETE CASCADE,
    user_id uuid NOT NULL,

    CONSTRAINT posts_custom_audience_member_pkey PRIMARY KEY (post_id, user_id)
);

CREATE INDEX posts_custom_audience_member_user_idx ON posts_custom_audience_member (user_id);

-- ---------------------------------------------------------------------------
-- Tags
--
-- PENDING_REVIEW by default, because privacy.tags.review_required defaults to
-- true. A pending tag appears nowhere - not on the target's profile, not in their
-- tagged media, not in search.
-- ---------------------------------------------------------------------------

CREATE TABLE posts_tag (
    id             uuid        NOT NULL PRIMARY KEY,
    post_id        uuid        NOT NULL REFERENCES posts_post(id) ON DELETE CASCADE,
    tagged_user_id uuid        NOT NULL,
    tagged_by      uuid        NOT NULL,
    state          varchar(20) NOT NULL DEFAULT 'PENDING_REVIEW',
    created_at     timestamptz NOT NULL DEFAULT now(),
    decided_at     timestamptz     NULL,

    CONSTRAINT posts_tag_unique UNIQUE (post_id, tagged_user_id),
    CONSTRAINT posts_tag_state_valid
        CHECK (state IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'REMOVED'))
);

CREATE INDEX posts_tag_tagged_user_idx ON posts_tag (tagged_user_id, created_at DESC)
    WHERE state = 'APPROVED';
CREATE INDEX posts_tag_pending_idx ON posts_tag (tagged_user_id, created_at DESC)
    WHERE state = 'PENDING_REVIEW';

-- ---------------------------------------------------------------------------
-- Polls
-- ---------------------------------------------------------------------------

CREATE TABLE posts_poll (
    id             uuid        NOT NULL PRIMARY KEY,
    post_id        uuid        NOT NULL UNIQUE REFERENCES posts_post(id) ON DELETE CASCADE,
    question       varchar(300)    NULL,
    multiple_choice boolean    NOT NULL DEFAULT false,
    closes_at      timestamptz NOT NULL,
    total_votes    integer     NOT NULL DEFAULT 0,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX posts_poll_closing_idx ON posts_poll (closes_at);

CREATE TABLE posts_poll_option (
    id         uuid        NOT NULL PRIMARY KEY,
    poll_id    uuid        NOT NULL REFERENCES posts_poll(id) ON DELETE CASCADE,
    label      varchar(120) NOT NULL,
    sort_order smallint    NOT NULL DEFAULT 0,
    vote_count integer     NOT NULL DEFAULT 0,

    CONSTRAINT posts_poll_option_vote_count_non_negative CHECK (vote_count >= 0)
);

CREATE INDEX posts_poll_option_poll_idx ON posts_poll_option (poll_id, sort_order);

CREATE TABLE posts_poll_vote (
    poll_id    uuid        NOT NULL REFERENCES posts_poll(id) ON DELETE CASCADE,
    option_id  uuid        NOT NULL REFERENCES posts_poll_option(id) ON DELETE CASCADE,
    voter_id   uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT posts_poll_vote_pkey PRIMARY KEY (poll_id, option_id, voter_id)
);

CREATE INDEX posts_poll_vote_voter_idx ON posts_poll_vote (voter_id, poll_id);

-- ---------------------------------------------------------------------------
-- Bookmarks
--
-- Private by design. Bookmarking never notifies the author, which is why it is a
-- separate action from reacting.
-- ---------------------------------------------------------------------------

CREATE TABLE posts_bookmark (
    user_id       uuid         NOT NULL,
    post_id       uuid         NOT NULL REFERENCES posts_post(id) ON DELETE CASCADE,
    collection    varchar(60)      NULL,
    created_at    timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT posts_bookmark_pkey PRIMARY KEY (user_id, post_id)
);

COMMENT ON TABLE posts_bookmark IS 'Private. Never surfaced to the post author.';

CREATE INDEX posts_bookmark_user_recent_idx ON posts_bookmark (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Drafts
--
-- Server-side so a draft survives losing a phone. Autosaved by the composer.
-- ---------------------------------------------------------------------------

CREATE TABLE posts_draft (
    id           uuid         NOT NULL PRIMARY KEY,
    author_id    uuid         NOT NULL,
    body         varchar(5000)    NULL,
    audience     varchar(16)      NULL,
    media_ids    uuid[]       NOT NULL DEFAULT '{}',
    community_id uuid             NULL,
    payload      jsonb            NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),
    updated_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE TRIGGER posts_draft_touch
    BEFORE UPDATE ON posts_draft
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE INDEX posts_draft_author_idx ON posts_draft (author_id, updated_at DESC);

-- ---------------------------------------------------------------------------
-- Hashtags
-- ---------------------------------------------------------------------------

CREATE TABLE posts_hashtag (
    tag            varchar(100) NOT NULL PRIMARY KEY,
    post_count     bigint       NOT NULL DEFAULT 0,
    -- Blocked tags return an empty, explained result rather than a 404, so a user
    -- searching a slur is told the tag is unavailable instead of being confused.
    blocked        boolean      NOT NULL DEFAULT false,
    blocked_reason varchar(200)     NULL,
    first_used_at  timestamptz  NOT NULL DEFAULT now(),
    last_used_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX posts_hashtag_trending_idx ON posts_hashtag (last_used_at DESC, post_count DESC)
    WHERE NOT blocked;
CREATE INDEX posts_hashtag_trgm_idx ON posts_hashtag USING gin (tag gin_trgm_ops);

CREATE TABLE posts_hashtag_follow (
    user_id    uuid         NOT NULL,
    tag        varchar(100) NOT NULL REFERENCES posts_hashtag(tag) ON DELETE CASCADE,
    created_at timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT posts_hashtag_follow_pkey PRIMARY KEY (user_id, tag)
);

CREATE INDEX posts_hashtag_follow_tag_idx ON posts_hashtag_follow (tag);

-- ---------------------------------------------------------------------------
-- Link previews
--
-- Populated by the unfurl worker through SafeHttpClient. Cached 24 hours by
-- normalised URL so a viral link is fetched once, not once per post.
-- ---------------------------------------------------------------------------

CREATE TABLE posts_link_preview (
    id             uuid         NOT NULL PRIMARY KEY,
    normalized_url varchar(2048) NOT NULL,
    url_hash       bytea        NOT NULL,
    title          varchar(300)     NULL,
    description    varchar(600)     NULL,
    site_name      varchar(120)     NULL,
    image_media_id uuid             NULL,
    canonical_url  varchar(2048)    NULL,
    -- Reputation drives the first-contact link policy and T0 link stripping.
    domain         varchar(255) NOT NULL,
    fetch_status   varchar(16)  NOT NULL DEFAULT 'PENDING',
    fetched_at     timestamptz      NULL,
    expires_at     timestamptz      NULL,
    created_at     timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT posts_link_preview_url_hash_unique UNIQUE (url_hash),
    CONSTRAINT posts_link_preview_status_valid
        CHECK (fetch_status IN ('PENDING', 'OK', 'FAILED', 'BLOCKED'))
);

COMMENT ON TABLE posts_link_preview IS
    'Unfurl results. Fetched only via platform.http.SafeHttpClient (SSRF-hardened, T-11). Only '
    'title/description/siteName/image/canonical are extracted; headers and raw bodies never stored.';

CREATE INDEX posts_link_preview_domain_idx ON posts_link_preview (domain);
CREATE INDEX posts_link_preview_expiry_idx ON posts_link_preview (expires_at)
    WHERE expires_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Comments
--
-- depth <= 3 is a hard constraint, not a convention. It keeps a thread loadable
-- in two queries (top level, then replies for visible roots) instead of a
-- recursive CTE of unbounded depth, and it keeps conversations readable.
-- ---------------------------------------------------------------------------

CREATE TABLE comments_comment (
    id                uuid         NOT NULL PRIMARY KEY,
    post_id           uuid         NOT NULL,
    author_id         uuid         NOT NULL,
    parent_comment_id uuid             NULL REFERENCES comments_comment(id) ON DELETE CASCADE,
    -- Denormalised thread root, so replies load with one indexed scan.
    root_comment_id   uuid             NULL,
    depth             smallint     NOT NULL DEFAULT 0,

    body              varchar(2000) NOT NULL,
    reaction_count    integer      NOT NULL DEFAULT 0,
    reply_count       integer      NOT NULL DEFAULT 0,

    -- HELD: caught by the post author's comment controls. Visible to its author
    -- only, and we say so - an honest "awaiting approval", never a silent drop.
    state             varchar(16)  NOT NULL DEFAULT 'PUBLISHED',
    hidden_at         timestamptz      NULL,
    pinned_at         timestamptz      NULL,

    created_at        timestamptz  NOT NULL DEFAULT now(),
    updated_at        timestamptz  NOT NULL DEFAULT now(),
    edited_at         timestamptz      NULL,
    deleted_at        timestamptz      NULL,

    CONSTRAINT comments_comment_depth_bounded CHECK (depth >= 0 AND depth <= 3),
    CONSTRAINT comments_comment_state_valid
        CHECK (state IN ('PUBLISHED', 'HELD', 'HIDDEN')),
    CONSTRAINT comments_comment_root_consistency CHECK (
        (depth = 0 AND parent_comment_id IS NULL)
        OR (depth > 0 AND parent_comment_id IS NOT NULL AND root_comment_id IS NOT NULL)
    ),
    CONSTRAINT comments_comment_counters_non_negative
        CHECK (reaction_count >= 0 AND reply_count >= 0)
);

CREATE TRIGGER comments_comment_touch
    BEFORE UPDATE ON comments_comment
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE INDEX comments_comment_post_toplevel_idx
    ON comments_comment (post_id, created_at)
    WHERE deleted_at IS NULL AND depth = 0 AND state = 'PUBLISHED';
CREATE INDEX comments_comment_thread_idx
    ON comments_comment (root_comment_id, created_at)
    WHERE deleted_at IS NULL AND state = 'PUBLISHED';
-- "Most liked" sort.
CREATE INDEX comments_comment_post_popular_idx
    ON comments_comment (post_id, reaction_count DESC, created_at)
    WHERE deleted_at IS NULL AND depth = 0 AND state = 'PUBLISHED';
CREATE INDEX comments_comment_author_idx
    ON comments_comment (author_id, created_at DESC) WHERE deleted_at IS NULL;
-- The post author's approval queue.
CREATE INDEX comments_comment_held_idx
    ON comments_comment (post_id, created_at) WHERE state = 'HELD';

CREATE TABLE comments_entity (
    id             uuid         NOT NULL PRIMARY KEY,
    comment_id     uuid         NOT NULL REFERENCES comments_comment(id) ON DELETE CASCADE,
    kind           varchar(16)  NOT NULL,
    offset_start   integer      NOT NULL,
    offset_end     integer      NOT NULL,
    target_user_id uuid             NULL,
    hashtag        varchar(100)     NULL,
    url            varchar(2048)    NULL,
    resolved       boolean      NOT NULL DEFAULT false,

    CONSTRAINT comments_entity_kind_valid
        CHECK (kind IN ('MENTION', 'HASHTAG', 'LINK', 'CASHTAG')),
    CONSTRAINT comments_entity_offsets_sane CHECK (offset_end > offset_start AND offset_start >= 0)
);

CREATE INDEX comments_entity_comment_idx ON comments_entity (comment_id, offset_start);
CREATE INDEX comments_entity_mention_idx ON comments_entity (target_user_id)
    WHERE kind = 'MENTION' AND target_user_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Comment controls (per author, not per post)
-- ---------------------------------------------------------------------------

CREATE TABLE comments_control (
    user_id             uuid        NOT NULL PRIMARY KEY,
    who_can_comment     varchar(24) NOT NULL DEFAULT 'EVERYONE',
    hold_for_review_from varchar(24) NOT NULL DEFAULT 'NO_ONE',
    blocked_keywords    text[]      NOT NULL DEFAULT '{}',
    updated_at          timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT comments_control_who_valid CHECK (who_can_comment IN (
        'EVERYONE', 'FOLLOWERS', 'FRIENDS', 'FRIENDS_OF_FRIENDS', 'CLOSE_FRIENDS', 'NO_ONE'
    )),
    CONSTRAINT comments_control_hold_valid CHECK (hold_for_review_from IN (
        'EVERYONE', 'FOLLOWERS', 'FRIENDS', 'FRIENDS_OF_FRIENDS', 'CLOSE_FRIENDS', 'NO_ONE'
    ))
);

COMMENT ON COLUMN comments_control.hold_for_review_from IS
    'Names who is TRUSTED to post without review. NO_ONE means nobody is held. The UI phrases it as '
    '"hold comments from people outside..." so a user never reasons about the enum.';

-- ---------------------------------------------------------------------------
-- Reaction types - configurable, not an enum
--
-- Adding a reaction is a row, not a deploy. is_active lets one be retired without
-- losing the history of reactions already given.
-- ---------------------------------------------------------------------------

CREATE TABLE reactions_type (
    key        varchar(24) NOT NULL PRIMARY KEY,
    icon_key   varchar(48) NOT NULL,
    sort_order smallint    NOT NULL DEFAULT 0,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE reactions_type IS
    'The configurable reaction set. Display labels resolve from message bundles by key; icons resolve '
    'from design tokens by icon_key. Neither is hardcoded.';

INSERT INTO reactions_type (key, icon_key, sort_order) VALUES
    ('LIKE',    'reaction.like',    1),
    ('LOVE',    'reaction.love',    2),
    ('LAUGH',   'reaction.laugh',   3),
    ('WOW',     'reaction.wow',     4),
    ('SAD',     'reaction.sad',     5),
    ('SUPPORT', 'reaction.support', 6);

-- ---------------------------------------------------------------------------
-- Reactions
-- ---------------------------------------------------------------------------

CREATE TABLE reactions_reaction (
    id            uuid        NOT NULL PRIMARY KEY,
    target_type   varchar(16) NOT NULL,
    target_id     uuid        NOT NULL,
    actor_id      uuid        NOT NULL,
    reaction_type varchar(24) NOT NULL REFERENCES reactions_type(key),
    created_at    timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT reactions_reaction_target_valid CHECK (target_type IN (
        'POST', 'COMMENT', 'STORY', 'MESSAGE', 'SHORT_VIDEO'
    ))
);

-- One reaction per actor per target. Changing type replaces rather than adds,
-- which is why the API uses PUT: a double-tap on a flaky connection is safe.
CREATE UNIQUE INDEX reactions_reaction_actor_target_unique
    ON reactions_reaction (target_type, target_id, actor_id);
CREATE INDEX reactions_reaction_target_type_idx
    ON reactions_reaction (target_id, reaction_type);
CREATE INDEX reactions_reaction_actor_idx ON reactions_reaction (actor_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Sharded counters
--
-- A viral post taking thousands of reactions per second would serialise every
-- writer on one counter row. Writes hash actor_id % 16 to pick a shard, so
-- contention drops by 16x. Reads SUM across shards and cache the total for 30 s.
-- ---------------------------------------------------------------------------

CREATE TABLE reactions_counter_shard (
    target_type   varchar(16) NOT NULL,
    target_id     uuid        NOT NULL,
    reaction_type varchar(24) NOT NULL,
    shard         smallint    NOT NULL,
    count         bigint      NOT NULL DEFAULT 0,

    CONSTRAINT reactions_counter_shard_pkey
        PRIMARY KEY (target_type, target_id, reaction_type, shard),
    CONSTRAINT reactions_counter_shard_range CHECK (shard >= 0 AND shard < 16),
    CONSTRAINT reactions_counter_shard_non_negative CHECK (count >= 0)
);

COMMENT ON TABLE reactions_counter_shard IS
    '16 shards per (target, reaction type), keyed by actor_id % 16. Removes the hot-row problem on a '
    'viral post. Summed on read, cached 30 s.';
