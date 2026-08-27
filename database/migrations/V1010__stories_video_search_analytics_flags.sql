-- ============================================================================
-- V1010 - Stories, short video, search, recommendations, analytics, feature flags
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Stories
-- ---------------------------------------------------------------------------

CREATE TABLE stories_story (
    id             uuid         NOT NULL PRIMARY KEY,
    author_id      uuid         NOT NULL,
    kind           varchar(16)  NOT NULL,
    media_asset_id uuid             NULL,
    text_body      varchar(500)     NULL,
    background     varchar(32)      NULL,
    audience       varchar(16)  NOT NULL DEFAULT 'FRIENDS',
    -- Configurable duration, default 24h. Stored absolute so expiry is deterministic.
    expires_at     timestamptz  NOT NULL,
    view_count     integer      NOT NULL DEFAULT 0,
    -- 7-day author-only window after expiry, then the media is archived.
    archived_at    timestamptz      NULL,
    created_at     timestamptz  NOT NULL DEFAULT now(),
    deleted_at     timestamptz      NULL,

    CONSTRAINT stories_story_kind_valid CHECK (kind IN ('PHOTO', 'VIDEO', 'TEXT')),
    CONSTRAINT stories_story_audience_valid CHECK (audience IN (
        'PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS'
    )),
    CONSTRAINT stories_story_has_content
        CHECK (media_asset_id IS NOT NULL OR text_body IS NOT NULL)
);

-- The story tray: unexpired stories from accounts the viewer follows.
CREATE INDEX stories_story_active_idx ON stories_story (author_id, created_at DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX stories_story_expiry_idx ON stories_story (expires_at)
    WHERE deleted_at IS NULL AND archived_at IS NULL;

CREATE TABLE stories_view (
    story_id   uuid        NOT NULL REFERENCES stories_story(id) ON DELETE CASCADE,
    viewer_id  uuid        NOT NULL,
    completed  boolean     NOT NULL DEFAULT false,
    viewed_at  timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT stories_view_pkey PRIMARY KEY (story_id, viewer_id)
);

CREATE INDEX stories_view_story_idx ON stories_view (story_id, viewed_at DESC);
CREATE INDEX stories_view_viewer_idx ON stories_view (viewer_id, viewed_at DESC);

CREATE TABLE stories_sticker (
    id         uuid        NOT NULL PRIMARY KEY,
    story_id   uuid        NOT NULL REFERENCES stories_story(id) ON DELETE CASCADE,
    kind       varchar(24) NOT NULL,
    payload    jsonb       NOT NULL,
    position_x real        NOT NULL DEFAULT 0.5,
    position_y real        NOT NULL DEFAULT 0.5,

    CONSTRAINT stories_sticker_kind_valid CHECK (kind IN (
        'MENTION', 'HASHTAG', 'POLL', 'LOCATION', 'TIME', 'MUSIC_PLACEHOLDER'
    ))
);

COMMENT ON COLUMN stories_sticker.kind IS
    'MUSIC_PLACEHOLDER is exactly that - no music licensing exists. It renders as a label, not as '
    'playable audio, so the product does not imply a capability it lacks.';

CREATE INDEX stories_sticker_story_idx ON stories_sticker (story_id);

-- ---------------------------------------------------------------------------
-- Short video
-- ---------------------------------------------------------------------------

CREATE TABLE shortvideo_item (
    id             uuid         NOT NULL PRIMARY KEY,
    author_id      uuid         NOT NULL,
    -- Every short video is also a post, so one composer, one moderation path, one
    -- reaction model. The immersive feed is a different SURFACE, not a different
    -- content type.
    post_id        uuid             NULL,
    media_asset_id uuid         NOT NULL,
    cover_media_id uuid             NULL,
    caption        varchar(2000)    NULL,
    duration_ms    integer      NOT NULL,
    audience       varchar(16)  NOT NULL DEFAULT 'PUBLIC',

    view_count     bigint       NOT NULL DEFAULT 0,
    completion_count bigint     NOT NULL DEFAULT 0,
    replay_count   bigint       NOT NULL DEFAULT 0,

    created_at     timestamptz  NOT NULL DEFAULT now(),
    deleted_at     timestamptz      NULL,

    CONSTRAINT shortvideo_item_duration_bounded
        CHECK (duration_ms > 0 AND duration_ms <= 180000)
);

CREATE INDEX shortvideo_item_author_idx ON shortvideo_item (author_id, created_at DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX shortvideo_item_public_recent_idx ON shortvideo_item (created_at DESC)
    WHERE deleted_at IS NULL AND audience = 'PUBLIC';

-- ---------------------------------------------------------------------------
-- Watch events
--
-- Recorded now, and NOT used for ranking yet. Stored so that when a recommendation
-- model is eventually justified there is real training data - and so that we can
-- say honestly today that no model exists (MODERATION_SYSTEM.md section 1.3,
-- FEATURE_MATRIX.md).
-- ---------------------------------------------------------------------------

CREATE TABLE shortvideo_watch_event (
    id               uuid        NOT NULL PRIMARY KEY,
    item_id          uuid        NOT NULL,
    viewer_id        uuid            NULL,
    event            varchar(24) NOT NULL,
    watched_ms       integer         NULL,
    completion_ratio real            NULL,
    replay_index     smallint        NULL,
    autoplay         boolean     NOT NULL DEFAULT true,
    is_metered       boolean         NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT shortvideo_watch_event_valid CHECK (event IN (
        'IMPRESSION', 'START', 'P25', 'P50', 'P75', 'COMPLETE', 'REPLAY', 'SKIP', 'REBUFFER'
    )),
    CONSTRAINT shortvideo_watch_event_ratio_range
        CHECK (completion_ratio IS NULL OR (completion_ratio >= 0 AND completion_ratio <= 1))
);

CREATE INDEX shortvideo_watch_event_item_idx ON shortvideo_watch_event (item_id, created_at DESC);
CREATE INDEX shortvideo_watch_event_viewer_idx ON shortvideo_watch_event (viewer_id, created_at DESC)
    WHERE viewer_id IS NOT NULL;
CREATE INDEX shortvideo_watch_event_reaper_idx ON shortvideo_watch_event (created_at);

CREATE TABLE shortvideo_progress (
    item_id    uuid        NOT NULL,
    viewer_id  uuid        NOT NULL,
    position_ms integer    NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT shortvideo_progress_pkey PRIMARY KEY (item_id, viewer_id)
);

CREATE INDEX shortvideo_progress_reaper_idx ON shortvideo_progress (updated_at);

-- ---------------------------------------------------------------------------
-- Search
--
-- One denormalised document table across every searchable entity, so a single query
-- can span people, posts, communities, pages and events without a five-way union.
-- Built from domain events; the visibility descriptor lets the bulk of filtering
-- happen index-side, with a post-filter through the privacy gate for the tail
-- (the index can lag a block by up to 2 seconds).
-- ---------------------------------------------------------------------------

CREATE TABLE search_document (
    entity_type    varchar(24)  NOT NULL,
    entity_id      uuid         NOT NULL,
    owner_id       uuid             NULL,
    title          varchar(300)     NULL,
    body           varchar(5000)    NULL,
    -- Denormalised so the index can exclude most of what a viewer may not see before
    -- the privacy gate runs on the remainder.
    audience       varchar(16)      NULL,
    visibility_flags varchar(24)[] NOT NULL DEFAULT '{}',
    community_id   uuid             NULL,
    language       varchar(10)      NULL,
    popularity     real         NOT NULL DEFAULT 0,
    search_vector  tsvector         NULL,
    created_at     timestamptz  NOT NULL,
    indexed_at     timestamptz  NOT NULL DEFAULT now(),
    source_event_id uuid            NULL,

    CONSTRAINT search_document_pkey PRIMARY KEY (entity_type, entity_id),
    CONSTRAINT search_document_entity_type_valid CHECK (entity_type IN (
        'USER', 'POST', 'COMMUNITY', 'PAGE', 'EVENT', 'HASHTAG', 'SHORT_VIDEO'
    ))
);

COMMENT ON COLUMN search_document.source_event_id IS
    'The domain event that produced this row. Lets the reconciliation job report drift between the '
    'index and the owning module rather than silently diverging.';

CREATE INDEX search_document_vector_idx ON search_document USING gin (search_vector);
CREATE INDEX search_document_title_trgm_idx ON search_document USING gin (title gin_trgm_ops);
CREATE INDEX search_document_owner_idx ON search_document (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX search_document_type_popularity_idx
    ON search_document (entity_type, popularity DESC, created_at DESC);

CREATE TABLE search_recent_query (
    user_id    uuid         NOT NULL,
    query      varchar(200) NOT NULL,
    searched_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT search_recent_query_pkey PRIMARY KEY (user_id, query)
);

CREATE INDEX search_recent_query_user_idx ON search_recent_query (user_id, searched_at DESC);

CREATE TABLE search_trending (
    id           uuid         NOT NULL PRIMARY KEY,
    scope        varchar(16)  NOT NULL DEFAULT 'GLOBAL',
    country_code varchar(2)          NULL,
    term         varchar(200) NOT NULL,
    entity_type  varchar(24)      NULL,
    entity_id    uuid             NULL,
    volume       integer      NOT NULL DEFAULT 0,
    -- Rate of change, not raw volume. A term that is always popular is not trending.
    velocity     real         NOT NULL DEFAULT 0,
    computed_at  timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT search_trending_scope_valid CHECK (scope IN ('GLOBAL', 'COUNTRY'))
);

CREATE INDEX search_trending_lookup_idx
    ON search_trending (scope, country_code, velocity DESC, computed_at DESC);

-- Query log for zero-result analysis. Stores the LENGTH and language, never the
-- query text of an authenticated user's search (EVENT_SCHEMA.md section 1.1).
CREATE TABLE search_query_log (
    id             uuid        NOT NULL PRIMARY KEY,
    query_hash     bytea       NOT NULL,
    query_length   smallint    NOT NULL,
    query_language varchar(10)     NULL,
    search_type    varchar(24) NOT NULL,
    result_count   integer     NOT NULL,
    latency_ms     integer         NULL,
    had_correction boolean     NOT NULL DEFAULT false,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX search_query_log_zero_result_idx ON search_query_log (created_at DESC)
    WHERE result_count = 0;

-- ---------------------------------------------------------------------------
-- Recommendations
-- ---------------------------------------------------------------------------

CREATE TABLE recommendations_feature (
    user_id     uuid        NOT NULL,
    feature_key varchar(64) NOT NULL,
    value       real        NOT NULL,
    computed_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT recommendations_feature_pkey PRIMARY KEY (user_id, feature_key)
);

COMMENT ON TABLE recommendations_feature IS
    'Derived ranking features. 90-day rolling retention; not computed at all for users who set '
    'privacy.data.personalised_recommendations = false, or for minor accounts.';

CREATE INDEX recommendations_feature_reaper_idx ON recommendations_feature (computed_at);

CREATE TABLE recommendations_candidate (
    id             uuid        NOT NULL PRIMARY KEY,
    user_id        uuid        NOT NULL,
    domain         varchar(24) NOT NULL,
    candidate_type varchar(24) NOT NULL,
    candidate_id   uuid        NOT NULL,
    score          real        NOT NULL,
    -- Shown to the user ("2 mutual friends"). A recommendation the user cannot
    -- explain is one they cannot steer.
    reason_code    varchar(48)     NULL,
    generated_at   timestamptz NOT NULL DEFAULT now(),
    expires_at     timestamptz NOT NULL,

    CONSTRAINT recommendations_candidate_domain_valid CHECK (domain IN (
        'PEOPLE', 'COMMUNITIES', 'CREATORS', 'POSTS', 'SHORT_VIDEOS', 'TOPICS'
    ))
);

-- expires_at trails the sort key so a candidate read gets both the ordering and the
-- freshness filter from one index. It cannot be a WHERE predicate because an index
-- predicate must be IMMUTABLE and now() is not.
CREATE INDEX recommendations_candidate_user_idx
    ON recommendations_candidate (user_id, domain, score DESC, expires_at);
CREATE INDEX recommendations_candidate_expiry_idx ON recommendations_candidate (expires_at);

CREATE TABLE recommendations_impression (
    id             uuid        NOT NULL PRIMARY KEY,
    user_id        uuid        NOT NULL,
    domain         varchar(24) NOT NULL,
    candidate_id   uuid        NOT NULL,
    position       smallint    NOT NULL,
    outcome        varchar(24) NOT NULL DEFAULT 'SHOWN',
    created_at     timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT recommendations_impression_outcome_valid
        CHECK (outcome IN ('SHOWN', 'ACCEPTED', 'DISMISSED'))
);

CREATE INDEX recommendations_impression_user_idx
    ON recommendations_impression (user_id, created_at DESC);
-- Dismissed candidates must not come back tomorrow.
CREATE INDEX recommendations_impression_dismissed_idx
    ON recommendations_impression (user_id, candidate_id) WHERE outcome = 'DISMISSED';

-- ---------------------------------------------------------------------------
-- Analytics
--
-- actor_key is HMAC(userId, analyticsSalt), environment-scoped. The analytics
-- schema joins on this and NEVER on user_id, which is what makes ANALYST
-- aggregate-only enforceable rather than aspirational (RBAC_MATRIX.md section 5.2).
-- ---------------------------------------------------------------------------

CREATE TABLE analytics_event (
    id            uuid         NOT NULL,
    name          varchar(64)  NOT NULL,
    schema_version integer     NOT NULL DEFAULT 1,
    occurred_at   timestamptz  NOT NULL,
    received_at   timestamptz  NOT NULL DEFAULT now(),
    actor_key     bytea            NULL,
    anonymous_id  varchar(64)      NULL,
    session_id    uuid             NULL,
    correlation_id varchar(64)     NULL,
    context       jsonb        NOT NULL,
    properties    jsonb            NULL,

    CONSTRAINT analytics_event_pkey PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

COMMENT ON TABLE analytics_event IS
    'Product analytics. No user_id column by design - only a pseudonymous actor_key. 13-month '
    'retention via monthly partition drops.';
COMMENT ON COLUMN analytics_event.properties IS
    'No PII, no free text a user typed, no query text, no bodies. Enforced by '
    'AnalyticsPropertyDenyListTest.';

CREATE INDEX analytics_event_name_idx ON analytics_event (name, occurred_at DESC);
CREATE INDEX analytics_event_actor_idx ON analytics_event (actor_key, occurred_at DESC)
    WHERE actor_key IS NOT NULL;
CREATE INDEX analytics_event_session_idx ON analytics_event (session_id)
    WHERE session_id IS NOT NULL;

DO $$
DECLARE
    offset_months integer;
BEGIN
    FOR offset_months IN -1..3 LOOP
        PERFORM nexora_ensure_month_partition(
            'analytics_event',
            (date_trunc('month', now()) + (offset_months || ' month')::interval)::date
        );
    END LOOP;
END;
$$;

CREATE TABLE analytics_daily_metric (
    metric_date  date         NOT NULL,
    metric_key   varchar(64)  NOT NULL,
    dimension    varchar(64)  NOT NULL DEFAULT 'all',
    value        numeric(18, 4) NOT NULL,
    -- Aggregates below a bucket size of 25 are refused, not silently suppressed, so an
    -- analyst cannot mount a differencing attack across queries.
    sample_size  integer          NULL,
    computed_at  timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT analytics_daily_metric_pkey PRIMARY KEY (metric_date, metric_key, dimension)
);

COMMENT ON TABLE analytics_daily_metric IS
    'Nightly rollup. Primary metrics AND counter-metrics land here, so a dashboard cannot show one '
    'without the other (PRD.md section 8.3).';

CREATE INDEX analytics_daily_metric_key_idx
    ON analytics_daily_metric (metric_key, metric_date DESC);

CREATE TABLE analytics_cohort (
    cohort_date   date        NOT NULL,
    day_offset    smallint    NOT NULL,
    cohort_size   integer     NOT NULL,
    retained      integer     NOT NULL,

    CONSTRAINT analytics_cohort_pkey PRIMARY KEY (cohort_date, day_offset)
);

-- ---------------------------------------------------------------------------
-- Feature flags
--
-- Percentage rollout hashes a stable (flagKey, userId) pair, so a user does not
-- flip between requests - which would make an experiment readout meaningless and
-- the product feel broken.
-- ---------------------------------------------------------------------------

CREATE TABLE featureflags_flag (
    key           varchar(80)  NOT NULL PRIMARY KEY,
    description   varchar(500) NOT NULL,
    flag_type     varchar(16)  NOT NULL DEFAULT 'RELEASE',
    enabled       boolean      NOT NULL DEFAULT false,
    rollout_percent smallint   NOT NULL DEFAULT 0,
    -- A kill switch is permanent and tested quarterly; a release flag older than two
    -- releases past full rollout is reported weekly and deleted.
    is_kill_switch boolean     NOT NULL DEFAULT false,
    created_at    timestamptz  NOT NULL DEFAULT now(),
    updated_at    timestamptz  NOT NULL DEFAULT now(),
    updated_by    uuid             NULL,
    -- Set when a flag reaches 100%. Drives the stale-flag report.
    fully_rolled_out_at timestamptz  NULL,

    CONSTRAINT featureflags_flag_type_valid CHECK (flag_type IN (
        'RELEASE', 'KILL_SWITCH', 'EXPERIMENT', 'PERMISSION'
    )),
    CONSTRAINT featureflags_flag_rollout_range CHECK (rollout_percent BETWEEN 0 AND 100)
);

CREATE TRIGGER featureflags_flag_touch
    BEFORE UPDATE ON featureflags_flag
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE INDEX featureflags_flag_stale_idx ON featureflags_flag (fully_rolled_out_at)
    WHERE flag_type = 'RELEASE' AND fully_rolled_out_at IS NOT NULL;

CREATE TABLE featureflags_rule (
    id         uuid         NOT NULL PRIMARY KEY,
    flag_key   varchar(80)  NOT NULL REFERENCES featureflags_flag(key) ON DELETE CASCADE,
    dimension  varchar(24)  NOT NULL,
    operator   varchar(16)  NOT NULL DEFAULT 'IN',
    values     text[]       NOT NULL,
    result     boolean      NOT NULL,
    sort_order smallint     NOT NULL DEFAULT 0,

    CONSTRAINT featureflags_rule_dimension_valid CHECK (dimension IN (
        'USER_ID', 'PLATFORM', 'APP_VERSION', 'COUNTRY', 'ROLE', 'TRUST_LEVEL', 'REGION'
    )),
    CONSTRAINT featureflags_rule_operator_valid
        CHECK (operator IN ('IN', 'NOT_IN', 'GTE', 'LT'))
);

CREATE INDEX featureflags_rule_flag_idx ON featureflags_rule (flag_key, sort_order);

CREATE TABLE featureflags_config (
    key         varchar(120) NOT NULL PRIMARY KEY,
    value       text         NOT NULL,
    value_type  varchar(16)  NOT NULL DEFAULT 'STRING',
    description varchar(500)     NULL,
    -- Prevents a runtime change from raising a limiter beyond 10x its documented
    -- baseline, or disabling it entirely (that needs a kill switch plus an incident).
    min_value   numeric          NULL,
    max_value   numeric          NULL,
    updated_at  timestamptz  NOT NULL DEFAULT now(),
    updated_by  uuid             NULL,

    CONSTRAINT featureflags_config_value_type_valid
        CHECK (value_type IN ('STRING', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'DURATION', 'JSON'))
);

CREATE TRIGGER featureflags_config_touch
    BEFORE UPDATE ON featureflags_config
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE TABLE featureflags_min_version (
    platform          varchar(16) NOT NULL PRIMARY KEY,
    minimum_supported varchar(20) NOT NULL,
    -- A separate, higher bar. Used ONLY for a security fix, with a written
    -- justification, because a forced update is hostile to users on old devices.
    forced_update_below varchar(20)   NULL,
    upgrade_url       varchar(500)    NULL,
    updated_at        timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT featureflags_min_version_platform_valid
        CHECK (platform IN ('android', 'ios', 'web', 'admin'))
);

INSERT INTO featureflags_min_version (platform, minimum_supported, upgrade_url) VALUES
    ('android', '1.0.0', 'https://play.google.com/store/apps/details?id=com.nexora.app'),
    ('ios',     '1.0.0', 'https://apps.apple.com/app/nexora'),
    ('web',     '0.0.0', NULL),
    ('admin',   '0.0.0', NULL);

CREATE TABLE admin_announcement (
    id          uuid         NOT NULL PRIMARY KEY,
    title       varchar(200) NOT NULL,
    body        varchar(2000) NOT NULL,
    severity    varchar(16)  NOT NULL DEFAULT 'INFO',
    target      jsonb            NULL,
    starts_at   timestamptz  NOT NULL DEFAULT now(),
    ends_at     timestamptz      NULL,
    created_by  uuid         NOT NULL,
    created_at  timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT admin_announcement_severity_valid
        CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL'))
);

CREATE INDEX admin_announcement_active_idx ON admin_announcement (starts_at, ends_at);

CREATE TABLE admin_legal_hold (
    id                 uuid         NOT NULL PRIMARY KEY,
    subject_user_id    uuid             NULL,
    scope              varchar(200) NOT NULL,
    legal_approval_ref varchar(200) NOT NULL,
    placed_by          uuid         NOT NULL,
    reason             varchar(1000) NOT NULL,
    created_at         timestamptz  NOT NULL DEFAULT now(),
    lifted_at          timestamptz      NULL,
    lifted_by          uuid             NULL
);

COMMENT ON TABLE admin_legal_hold IS
    'Suspends deletion and retention for a specific matter. The deletion saga re-checks this at the '
    'point of no return, and the grace period does not start until a hold lifts.';

CREATE INDEX admin_legal_hold_active_idx ON admin_legal_hold (subject_user_id)
    WHERE lifted_at IS NULL;
