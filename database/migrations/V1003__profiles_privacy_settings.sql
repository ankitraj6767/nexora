-- ============================================================================
-- V1003 - Profiles, onboarding, privacy and notification settings
--
-- References:
--   docs/security/PRIVACY_MODEL.md section 2 (the 30-setting catalogue)
--   docs/product/USER_FLOWS.md section 2 (the 15 onboarding steps)
-- ============================================================================

-- ---------------------------------------------------------------------------
-- profiles_profile
--
-- Split from identity_user deliberately. identity owns "does this account exist
-- and may it act"; profiles owns "how does it present itself". The split means a
-- profile read on a feed page never touches the credential-adjacent table, and it
-- keeps identity_user narrow enough to stay in cache.
-- ---------------------------------------------------------------------------

CREATE TABLE profiles_profile (
    user_id          uuid         NOT NULL PRIMARY KEY,
    bio              varchar(300)     NULL,
    pronouns         varchar(40)      NULL,
    -- City-level free text. Nexora never stores a precise home coordinate.
    location_text    varchar(120)     NULL,
    website_url      varchar(500)     NULL,

    -- Cross-module references to media_asset. Bare uuid with no FK: media is a
    -- separately-extractable module (MODULE_BOUNDARIES.md rule 3).
    avatar_media_id  uuid             NULL,
    cover_media_id   uuid             NULL,
    -- 20-byte gradient placeholder so a feed never shows a grey rectangle while an
    -- avatar loads on a slow connection.
    avatar_blurhash  varchar(64)      NULL,

    workplace        varchar(120)     NULL,
    education        varchar(120)     NULL,

    is_verified      boolean      NOT NULL DEFAULT false,
    verified_at      timestamptz      NULL,

    -- Weighted full-text vector. Display name and handle live on identity_user and
    -- are indexed there; this covers the profile's own prose.
    search_vector    tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('simple', coalesce(bio, '')), 'C') ||
        setweight(to_tsvector('simple', coalesce(location_text, '')), 'D')
    ) STORED,

    created_at       timestamptz  NOT NULL DEFAULT now(),
    updated_at       timestamptz  NOT NULL DEFAULT now()
);

COMMENT ON COLUMN profiles_profile.avatar_media_id IS
    'Logical reference to media_asset.id. No FK by design - see MODULE_BOUNDARIES.md.';

CREATE TRIGGER profiles_profile_touch
    BEFORE UPDATE ON profiles_profile
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE INDEX profiles_profile_search_idx ON profiles_profile USING gin (search_vector);
CREATE INDEX profiles_profile_verified_idx ON profiles_profile (user_id) WHERE is_verified;

-- ---------------------------------------------------------------------------
-- Profile links
--
-- A list rather than a single column because creators and businesses routinely
-- have several, and because each needs its own verification state.
-- ---------------------------------------------------------------------------

CREATE TABLE profiles_link (
    id          uuid         NOT NULL PRIMARY KEY,
    user_id     uuid         NOT NULL,
    label       varchar(60)  NOT NULL,
    url         varchar(500) NOT NULL,
    sort_order  smallint     NOT NULL DEFAULT 0,
    -- Ownership proof (a reciprocal link or a DNS record). Unverified links are
    -- rendered as plain text for T0 accounts, which removes the value of using a
    -- profile link as spam distribution.
    verified_at timestamptz      NULL,
    created_at  timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT profiles_link_scheme CHECK (url ~* '^https?://')
);

CREATE INDEX profiles_link_user_idx ON profiles_link (user_id, sort_order);

-- ---------------------------------------------------------------------------
-- Badges
-- ---------------------------------------------------------------------------

CREATE TABLE profiles_badge (
    id         uuid        NOT NULL PRIMARY KEY,
    user_id    uuid        NOT NULL,
    badge_key  varchar(48) NOT NULL,
    awarded_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz     NULL,

    CONSTRAINT profiles_badge_unique UNIQUE (user_id, badge_key)
);

CREATE INDEX profiles_badge_user_idx ON profiles_badge (user_id);

-- ---------------------------------------------------------------------------
-- Interests
--
-- Reference table plus a join, rather than free text, so that recommendations can
-- reason about them and so the onboarding picker is a bounded list in every
-- language.
-- ---------------------------------------------------------------------------

CREATE TABLE profiles_interest_topic (
    id          uuid        NOT NULL PRIMARY KEY,
    key         varchar(48) NOT NULL UNIQUE,
    category    varchar(48) NOT NULL,
    sort_order  smallint    NOT NULL DEFAULT 0,
    is_active   boolean     NOT NULL DEFAULT true
);

COMMENT ON TABLE profiles_interest_topic IS
    'Reference list. Display names are resolved from message bundles by key, so adding a language '
    'does not require a data migration.';

CREATE TABLE profiles_interest (
    user_id    uuid        NOT NULL,
    topic_id   uuid        NOT NULL REFERENCES profiles_interest_topic(id) ON DELETE CASCADE,
    -- 1.0 when chosen explicitly during onboarding; derived values are lower, so a
    -- stated interest always outweighs an inferred one.
    weight     real        NOT NULL DEFAULT 1.0,
    source     varchar(16) NOT NULL DEFAULT 'EXPLICIT',
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT profiles_interest_pkey PRIMARY KEY (user_id, topic_id),
    CONSTRAINT profiles_interest_source_valid CHECK (source IN ('EXPLICIT', 'DERIVED')),
    CONSTRAINT profiles_interest_weight_range CHECK (weight >= 0 AND weight <= 1)
);

CREATE INDEX profiles_interest_topic_idx ON profiles_interest (topic_id);

-- ---------------------------------------------------------------------------
-- Onboarding state
--
-- A resumable state machine rather than a boolean, so abandoning at step 8 and
-- returning three days later on a different device continues where it left off.
-- ---------------------------------------------------------------------------

CREATE TABLE users_onboarding_state (
    user_id        uuid         NOT NULL PRIMARY KEY,
    current_step   smallint     NOT NULL DEFAULT 1,
    completed_steps smallint[]  NOT NULL DEFAULT '{}',
    skipped_steps  smallint[]   NOT NULL DEFAULT '{}',
    completed_at   timestamptz      NULL,
    started_at     timestamptz  NOT NULL DEFAULT now(),
    updated_at     timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT users_onboarding_state_step_range CHECK (current_step BETWEEN 1 AND 15)
);

CREATE TRIGGER users_onboarding_state_touch
    BEFORE UPDATE ON users_onboarding_state
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

-- Finding people who stalled is a growth question asked often enough to index.
CREATE INDEX users_onboarding_state_incomplete_idx
    ON users_onboarding_state (current_step, started_at)
    WHERE completed_at IS NULL;

-- ---------------------------------------------------------------------------
-- privacy_settings
--
-- One row per user. The 30 controls live in a jsonb document, with generated
-- columns for the handful used in SQL predicates.
--
-- Why jsonb rather than 30 columns: the catalogue grows, and every addition would
-- otherwise be an ALTER TABLE on a table read on every request. Why generated
-- columns for some: a setting used in a WHERE clause must be indexable, and
-- extracting it from jsonb per row is not.
-- ---------------------------------------------------------------------------

CREATE TABLE privacy_settings (
    user_id       uuid        NOT NULL PRIMARY KEY,
    settings      jsonb       NOT NULL,
    -- Which keys the user has actually chosen. A key absent here follows the
    -- current default; a key present keeps the user's value even if we change the
    -- default later (PRIVACY_MODEL.md section 2.4).
    explicit_keys text[]      NOT NULL DEFAULT '{}',
    version       integer     NOT NULL DEFAULT 1,
    updated_at    timestamptz NOT NULL DEFAULT now(),

    -- Generated columns for the settings that appear in query predicates.
    profile_visibility varchar(24) GENERATED ALWAYS AS
        (settings #>> '{privacy,profile,visibility}') STORED,
    profile_searchability varchar(24) GENERATED ALWAYS AS
        (settings #>> '{privacy,profile,searchability}') STORED,
    search_engine_indexing boolean GENERATED ALWAYS AS
        ((settings #>> '{privacy,search_engine_indexing}')::boolean) STORED,
    suggest_to_others boolean GENERATED ALWAYS AS
        ((settings #>> '{privacy,profile,suggest_to_others}')::boolean) STORED,
    personalised_recommendations boolean GENERATED ALWAYS AS
        ((settings #>> '{privacy,data,personalised_recommendations}')::boolean) STORED,
    analytics_telemetry boolean GENERATED ALWAYS AS
        ((settings #>> '{privacy,data,analytics_telemetry}')::boolean) STORED
);

COMMENT ON TABLE privacy_settings IS
    'The 30 privacy controls. Evaluated by privacy.api.PrivacyDecisionService - the single '
    'visibility evaluator every read path calls.';
COMMENT ON COLUMN privacy_settings.explicit_keys IS
    'Keys the user explicitly set. Absent keys follow the live default; present keys are preserved '
    'across default changes.';

CREATE TRIGGER privacy_settings_touch
    BEFORE UPDATE ON privacy_settings
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

-- Sitemap generation and the recommendation candidate filter are the two queries
-- that scan by setting, and both are narrow.
CREATE INDEX privacy_settings_indexable_idx ON privacy_settings (user_id)
    WHERE search_engine_indexing AND profile_visibility = 'EVERYONE';
CREATE INDEX privacy_settings_suggestible_idx ON privacy_settings (user_id)
    WHERE suggest_to_others;

-- ---------------------------------------------------------------------------
-- Settings change history
--
-- Retained two years and visible to the user. Someone who tightens a setting and
-- later finds content exposed deserves to see exactly what changed and when.
-- ---------------------------------------------------------------------------

CREATE TABLE privacy_settings_change (
    id           uuid         NOT NULL PRIMARY KEY,
    user_id      uuid         NOT NULL,
    setting_key  varchar(120) NOT NULL,
    old_value    varchar(64)      NULL,
    new_value    varchar(64)      NULL,
    -- More restrictive changes are the ones a user is most likely to be checking.
    more_restrictive boolean      NULL,
    actor_id     uuid             NULL,
    request_id   varchar(64)      NULL,
    changed_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX privacy_settings_change_user_idx
    ON privacy_settings_change (user_id, changed_at DESC);

-- ---------------------------------------------------------------------------
-- Consent records
--
-- Never overwritten. A withdrawal is a new row, because we must be able to show
-- why processing was lawful at the time it happened - which means the record has
-- to outlive the data it authorised (PRIVACY_MODEL.md section 5).
-- ---------------------------------------------------------------------------

CREATE TABLE privacy_consent_record (
    id              uuid         NOT NULL PRIMARY KEY,
    -- One of user_id or device_id is present: consent is captured before signup in
    -- consent-required regions, keyed to the device until an account exists.
    user_id         uuid             NULL,
    device_id_hash  bytea            NULL,
    purpose         varchar(48)  NOT NULL,
    decision        varchar(16)  NOT NULL,
    consent_version integer      NOT NULL,
    mechanism       varchar(24)  NOT NULL,
    region          varchar(16)  NOT NULL,
    request_id      varchar(64)      NULL,
    decided_at      timestamptz  NOT NULL DEFAULT now(),
    expires_at      timestamptz      NULL,

    CONSTRAINT privacy_consent_record_purpose_valid CHECK (purpose IN (
        'ANALYTICS', 'PERSONALISATION', 'ADVERTISING', 'MARKETING_EMAIL'
    )),
    CONSTRAINT privacy_consent_record_decision_valid
        CHECK (decision IN ('GRANTED', 'DENIED', 'WITHDRAWN')),
    CONSTRAINT privacy_consent_record_mechanism_valid CHECK (mechanism IN (
        'BANNER', 'SETTINGS', 'SIGNUP_FLOW', 'GPC_SIGNAL', 'REGIONAL_DEFAULT'
    )),
    CONSTRAINT privacy_consent_record_subject
        CHECK (user_id IS NOT NULL OR device_id_hash IS NOT NULL)
);

COMMENT ON TABLE privacy_consent_record IS
    'Append-only consent ledger. A withdrawal is a new row; records survive deletion of the data '
    'they authorised, pseudonymised.';

CREATE INDEX privacy_consent_record_user_idx
    ON privacy_consent_record (user_id, purpose, decided_at DESC);
CREATE INDEX privacy_consent_record_device_idx
    ON privacy_consent_record (device_id_hash, purpose, decided_at DESC)
    WHERE device_id_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Data subject requests
-- ---------------------------------------------------------------------------

CREATE TABLE privacy_data_request (
    id                   uuid         NOT NULL PRIMARY KEY,
    user_id              uuid         NOT NULL,
    request_type         varchar(24)  NOT NULL,
    status               varchar(32)  NOT NULL DEFAULT 'RECEIVED',
    identity_verified_at timestamptz      NULL,
    verified_by          uuid             NULL,
    -- Set for a deletion request. Deletion proceeds only after this passes and a
    -- legal-hold re-check succeeds.
    grace_ends_at        timestamptz      NULL,
    started_at           timestamptz      NULL,
    completed_at         timestamptz      NULL,
    -- SHA-256 of the export manifest, so a user can verify the archive they
    -- downloaded is the one we produced.
    manifest_hash        bytea            NULL,
    export_object_key    varchar(500)     NULL,
    export_expires_at    timestamptz      NULL,
    retention_exceptions jsonb            NULL,
    failure_reason       varchar(500)     NULL,
    created_at           timestamptz  NOT NULL DEFAULT now(),
    updated_at           timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT privacy_data_request_type_valid CHECK (request_type IN (
        'EXPORT', 'DELETION', 'CORRECTION', 'RESTRICTION', 'OBJECTION'
    )),
    CONSTRAINT privacy_data_request_status_valid CHECK (status IN (
        'RECEIVED', 'VERIFIED', 'IN_PROGRESS', 'COMPLETED',
        'PARTIALLY_FULFILLED', 'REJECTED', 'CANCELLED'
    ))
);

COMMENT ON COLUMN privacy_data_request.retention_exceptions IS
    'What survived and why. Reported to the user in the completion notice rather than omitted.';

CREATE TRIGGER privacy_data_request_touch
    BEFORE UPDATE ON privacy_data_request
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE INDEX privacy_data_request_user_idx ON privacy_data_request (user_id, created_at DESC);
CREATE INDEX privacy_data_request_pending_idx ON privacy_data_request (status, created_at)
    WHERE status IN ('RECEIVED', 'VERIFIED', 'IN_PROGRESS');
CREATE INDEX privacy_data_request_grace_idx ON privacy_data_request (grace_ends_at)
    WHERE request_type = 'DELETION' AND status = 'VERIFIED';

-- ---------------------------------------------------------------------------
-- Deletion replay
--
-- The register that makes a restore safe. Any restore from a backup taken before
-- a deletion completed must replay that deletion BEFORE the data serves traffic,
-- or the restore resurrects personal data we told someone was gone. Skipping this
-- is a SEV2 (DISASTER_RECOVERY.md section 3.1 step 4).
-- ---------------------------------------------------------------------------

CREATE TABLE privacy_deletion_replay (
    id                  uuid        NOT NULL PRIMARY KEY,
    user_id             uuid        NOT NULL,
    deletion_request_id uuid        NOT NULL,
    requested_at        timestamptz NOT NULL,
    completed_at        timestamptz NOT NULL,
    backup_horizon      date        NOT NULL,
    manifest            jsonb       NOT NULL,

    CONSTRAINT privacy_deletion_replay_request_unique UNIQUE (deletion_request_id)
);

COMMENT ON TABLE privacy_deletion_replay IS
    'Deletions to replay after any restore whose point-in-time precedes them. Rows older than their '
    'backup_horizon can be pruned because no live backup can contain the data.';

CREATE INDEX privacy_deletion_replay_horizon_idx ON privacy_deletion_replay (backup_horizon);
CREATE INDEX privacy_deletion_replay_requested_idx ON privacy_deletion_replay (requested_at);

-- ---------------------------------------------------------------------------
-- Notification preferences
--
-- Per category and per channel. Stored as a document for the same reason as
-- privacy settings: the category list grows.
-- ---------------------------------------------------------------------------

CREATE TABLE users_notification_setting (
    user_id      uuid        NOT NULL PRIMARY KEY,
    preferences  jsonb       NOT NULL,
    -- FULL | SENDER_ONLY | GENERIC. Controls what appears on a lock screen.
    preview_mode varchar(16) NOT NULL DEFAULT 'SENDER_ONLY',
    quiet_hours_start smallint    NULL,
    quiet_hours_end   smallint    NULL,
    updated_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT users_notification_setting_preview_valid
        CHECK (preview_mode IN ('FULL', 'SENDER_ONLY', 'GENERIC')),
    CONSTRAINT users_notification_setting_quiet_hours_valid CHECK (
        (quiet_hours_start IS NULL AND quiet_hours_end IS NULL)
        OR (quiet_hours_start BETWEEN 0 AND 23 AND quiet_hours_end BETWEEN 0 AND 23)
    )
);

CREATE TRIGGER users_notification_setting_touch
    BEFORE UPDATE ON users_notification_setting
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();
