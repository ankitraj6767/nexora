-- =============================================================================
-- V1036 — Platform announcements, runtime configuration history, persisted
--         moderation case notes.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- admin_announcement (V1010) gains the fields the admin CRUD needs.
--
-- target stays jsonb: {"platforms":[...], "countries":[...], "locales":[...]}, each
-- list optional and an empty/absent list meaning "everyone". Validated in Java,
-- because a CHECK over jsonb arrays is harder to read than the code that writes it.
-- withdrawn_at is a soft delete: an announcement somebody saw is part of the record
-- of what the platform told people, so it is withdrawn rather than erased.
-- -----------------------------------------------------------------------------
ALTER TABLE admin_announcement
    ADD COLUMN dismissible  boolean      NOT NULL DEFAULT true,
    ADD COLUMN updated_at   timestamptz  NOT NULL DEFAULT now(),
    ADD COLUMN updated_by   uuid             NULL,
    ADD COLUMN withdrawn_at timestamptz      NULL,
    ADD CONSTRAINT admin_announcement_window_valid CHECK (ends_at IS NULL OR ends_at > starts_at),
    -- A CRITICAL notice that anybody can swipe away is not critical.
    ADD CONSTRAINT admin_announcement_critical_not_dismissible
        CHECK (severity <> 'CRITICAL' OR NOT dismissible);

CREATE INDEX admin_announcement_list_idx ON admin_announcement (created_at DESC, id DESC);

CREATE TABLE admin_announcement_dismissal (
    announcement_id uuid        NOT NULL REFERENCES admin_announcement(id) ON DELETE CASCADE,
    user_id         uuid        NOT NULL,
    dismissed_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (announcement_id, user_id)
);

CREATE INDEX admin_announcement_dismissal_user_idx ON admin_announcement_dismissal (user_id);

COMMENT ON TABLE admin_announcement_dismissal IS
    'Which viewer dismissed which announcement. Erased with the account.';

-- -----------------------------------------------------------------------------
-- featureflags_config (V1010): the runtime override store.
--
-- version increments on every write and is the optimistic-concurrency token a
-- PUT may carry. min_value/max_value are written from the code-defined bounds for the
-- record and are NOT the authority — RuntimeSettingDefinition is (see its javadoc).
-- -----------------------------------------------------------------------------
ALTER TABLE featureflags_config
    ADD COLUMN version integer NOT NULL DEFAULT 1;

CREATE TABLE featureflags_config_history (
    id          uuid         NOT NULL PRIMARY KEY,
    key         varchar(120) NOT NULL,
    old_value   text             NULL,
    new_value   text             NULL,
    version     integer      NOT NULL,
    reason      varchar(500) NOT NULL,
    changed_by  uuid         NOT NULL,
    changed_at  timestamptz  NOT NULL DEFAULT now()
);

COMMENT ON TABLE featureflags_config_history IS
    'Every runtime configuration change, including reverts to the default (new_value NULL). Append-only.';

CREATE INDEX featureflags_config_history_key_idx
    ON featureflags_config_history (key, changed_at DESC, id DESC);

-- -----------------------------------------------------------------------------
-- moderation_case_note: escalation notes (previously only logged, and then not even
-- the text) and reviewer comments on a case.
-- -----------------------------------------------------------------------------
CREATE TABLE moderation_case_note (
    id         uuid         NOT NULL PRIMARY KEY,
    case_id    uuid         NOT NULL REFERENCES moderation_case(id) ON DELETE CASCADE,
    author_id  uuid         NOT NULL,
    kind       varchar(16)  NOT NULL,
    body       varchar(1000) NOT NULL,
    from_queue varchar(64)      NULL,
    to_queue   varchar(64)      NULL,
    created_at timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT moderation_case_note_kind_valid CHECK (kind IN ('ESCALATION', 'COMMENT'))
);

CREATE INDEX moderation_case_note_case_idx ON moderation_case_note (case_id, created_at);

-- The decision list sorts by creation with an id tiebreak.
CREATE INDEX IF NOT EXISTS moderation_decision_created_idx ON moderation_decision (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS moderation_decision_subject_idx ON moderation_decision (subject_user_id, created_at DESC);
