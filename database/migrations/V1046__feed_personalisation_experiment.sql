-- =============================================================================
-- V1046 — Personalised ranking as a guarded experiment.
--
-- The home feed can rank with a TREATMENT weight set (relationship and interest
-- boosted) for the accounts the flag below buckets in; everybody else gets CONTROL,
-- the shipped nexora.feed.weights. Which variant served a page is recorded twice:
-- a Micrometer counter, and the daily aggregate below.
--
-- The aggregate is keyed by (day, variant) and holds counts only — no user id, no
-- post id — so it can be kept and shown to staff without being personal data. It is
-- written by FeedExperimentRecorder, which accumulates in memory and flushes deltas
-- with an additive upsert, so a feed request never contends on these two rows.
--
-- Reports are NOT counted: they live in moderation, which publishes no report event
-- and whose api has no per-reporter read, so feed cannot attribute one to a variant.
-- The negative-feedback rate is hides + "not interested" per impression.
--
-- The guardrail row is the state the admin route shows: ARMED or TRIPPED, the last
-- comparison, and from which day the current arming counts data.
-- =============================================================================
CREATE TABLE feed_experiment_daily (
    day            date         NOT NULL,
    variant        varchar(16)  NOT NULL,
    pages_served   bigint       NOT NULL DEFAULT 0,
    items_served   bigint       NOT NULL DEFAULT 0,
    impressions    bigint       NOT NULL DEFAULT 0,
    hide_post      bigint       NOT NULL DEFAULT 0,
    hide_author    bigint       NOT NULL DEFAULT 0,
    not_interested bigint       NOT NULL DEFAULT 0,
    updated_at     timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT feed_experiment_daily_pkey PRIMARY KEY (day, variant),
    CONSTRAINT feed_experiment_daily_variant_valid CHECK (variant IN ('CONTROL', 'TREATMENT'))
);
COMMENT ON TABLE feed_experiment_daily IS
    'Per-day, per-ranking-variant counts for the personalised-ranking experiment. Counts only; no user or post '
    'column. Read by PersonalisationGuardrailWorker and GET /api/v1/admin/feed/experiments.';

CREATE TABLE feed_experiment_guardrail (
    flag_key              varchar(80)      NOT NULL PRIMARY KEY,
    state                 varchar(16)      NOT NULL DEFAULT 'ARMED',
    -- Aggregates from this day (UTC) onward count towards the comparison.
    armed_from            date             NOT NULL,
    last_evaluated_at     timestamptz          NULL,
    last_outcome          varchar(24)          NULL,
    control_impressions   bigint           NOT NULL DEFAULT 0,
    control_negative      bigint           NOT NULL DEFAULT 0,
    treatment_impressions bigint           NOT NULL DEFAULT 0,
    treatment_negative    bigint           NOT NULL DEFAULT 0,
    control_rate          double precision     NULL,
    treatment_rate        double precision     NULL,
    tripped_at            timestamptz          NULL,
    detail                varchar(500)         NULL,
    CONSTRAINT feed_experiment_guardrail_state_valid CHECK (state IN ('ARMED', 'TRIPPED'))
);
COMMENT ON TABLE feed_experiment_guardrail IS
    'Counter-metric guardrail state for a ranking experiment flag. TRIPPED means the worker turned the flag off '
    'itself (audited as the system actor); it re-arms when an operator turns the flag back on.';

INSERT INTO featureflags_flag (key, description, flag_type, enabled, rollout_percent)
VALUES ('feed.personalised-ranking',
        'Home feed ranks with the personalised (relationship/interest boosted) weight set. Guarded: turned off '
        'automatically when negative feedback per impression regresses against control.',
        'EXPERIMENT', false, 0)
ON CONFLICT (key) DO NOTHING;
