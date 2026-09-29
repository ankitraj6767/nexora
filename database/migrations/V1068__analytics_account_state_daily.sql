-- =============================================================================
-- V1068 — Account-state daily rollup, for GET /api/v1/admin/dashboard.
-- =============================================================================
-- AdminDashboardService computed every account figure live from identity_user on
-- each request: totals by state, registrations in the last 24 hours / 7 days, and
-- last_active_at windows. Correct, and not cheap at scale — seven counts over the
-- whole account table per dashboard load. The analytics rollup could not stand in
-- for them because it holds event-derived metrics, not account state.
--
-- This is that account-state rollup. DailyMetricsWorker writes one row per UTC
-- day, upserted on every hourly pass, from identity.api.AccountAdministration
-- .totals(now) — the same port and the same definitions the live path uses, so a
-- cut-over changes where a figure is read from and never what it means.
--
--   snapshot_date     the UTC day the snapshot was taken on (primary key).
--   computed_at       when the snapshot was taken. The 24h / 7d / 30d windows are
--                     relative to this instant, not to midnight.
--   accounts_by_state every NexoraPrincipal.AccountState with its count, zeros
--                     included, as a JSON object keyed by the state name.
--
-- The last pass of each day is what remains for it, so past rows form a daily
-- history of account state that the live query could never answer.
--
-- Reading: AdminDashboardService uses the newest row when its computed_at is
-- within the freshness window (two rollup intervals) and labels every figure
-- ROLLUP; otherwise it computes LIVE and says why (no row yet, or the newest is
-- stale because the worker is behind).
--
-- Aggregate counts only: no account id, no personal data. Not append-only (every
-- pass overwrites today's row). Default privileges (V1050) give nexora_app DML;
-- nexora_append_only_policy is unchanged. Nothing to erase: no row names anyone.
-- =============================================================================
CREATE TABLE analytics_account_state_daily (
    snapshot_date       date         NOT NULL,
    computed_at         timestamptz  NOT NULL,
    total_accounts      bigint       NOT NULL,
    accounts_by_state   jsonb        NOT NULL,
    registered_last_24h bigint       NOT NULL,
    registered_last_7d  bigint       NOT NULL,
    active_last_24h     bigint       NOT NULL,
    active_last_7d      bigint       NOT NULL,
    active_last_30d     bigint       NOT NULL,
    staff_accounts      bigint       NOT NULL,
    CONSTRAINT analytics_account_state_daily_pkey PRIMARY KEY (snapshot_date),
    CONSTRAINT analytics_account_state_daily_nonnegative CHECK (
        total_accounts >= 0 AND registered_last_24h >= 0 AND registered_last_7d >= 0
        AND active_last_24h >= 0 AND active_last_7d >= 0 AND active_last_30d >= 0
        AND staff_accounts >= 0),
    -- No "nested windows" check (24h <= 7d <= 30d): the counts are separate queries,
    -- and an account erased between two of them could break the ordering by one.
    -- A constraint that can fail on that race would drop the whole snapshot.
    CONSTRAINT analytics_account_state_daily_by_state_object CHECK (
        jsonb_typeof(accounts_by_state) = 'object'),
    CONSTRAINT analytics_account_state_daily_computed_on_day CHECK (
        (computed_at AT TIME ZONE 'UTC')::date = snapshot_date)
);

-- The dashboard read is "the newest snapshot"; the primary key already serves it
-- (ORDER BY snapshot_date DESC LIMIT 1), so no further index.

COMMENT ON TABLE analytics_account_state_daily IS
    'Account-state rollup: totals by state, registrations and last_active_at windows, one row per UTC day, '
    'upserted hourly by DailyMetricsWorker from identity.api.AccountAdministration.totals. Read by '
    'AdminDashboardService when fresh. Aggregate counts only. V1068.';
COMMENT ON COLUMN analytics_account_state_daily.accounts_by_state IS
    'Every AccountState name with its count, zeros included.';
