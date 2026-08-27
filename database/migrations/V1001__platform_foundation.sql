-- ============================================================================
-- V1001 - Platform foundation
--
-- Extensions, shared helper functions, and the transactional-outbox tables that
-- every module depends on.
--
-- References:
--   docs/database/ERD.md
--   docs/architecture/adr/0006-uuidv7-identifiers.md
--   docs/architecture/adr/0008-transactional-outbox.md
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------

-- pg_trgm powers typo tolerance and prefix autocomplete on handles and display
-- names. It is the reason Phase 1-6 does not need OpenSearch.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- citext is deliberately NOT used. Case-insensitive comparison is handled by
-- storing an explicitly normalised column alongside the original, so the
-- normalisation rule is visible in the schema and identical in application code.
-- A citext column hides the rule and behaves differently across collations.

-- unaccent supports search over Latin text with diacritics.
CREATE EXTENSION IF NOT EXISTS unaccent;

-- ---------------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------------

-- Keeps updated_at honest without every writer remembering to set it.
CREATE OR REPLACE FUNCTION nexora_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION nexora_touch_updated_at() IS
    'BEFORE UPDATE trigger function. Sets updated_at = now().';

-- Refuses any UPDATE or DELETE. Used to make the audit log append-only at the
-- database level, so that even a mistakenly-granted role cannot modify history.
CREATE OR REPLACE FUNCTION nexora_forbid_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Table % is append-only; % is not permitted.', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

COMMENT ON FUNCTION nexora_forbid_mutation() IS
    'BEFORE UPDATE OR DELETE trigger function that always raises. See THREAT_MODEL.md T-23.';

-- Canonical ordering for symmetric relations (friendships, block pairs).
-- Storing one row per pair instead of two halves the table and removes the
-- "only one direction exists" bug class entirely.
CREATE OR REPLACE FUNCTION nexora_pair_low(a uuid, b uuid)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$ SELECT CASE WHEN a < b THEN a ELSE b END $$;

CREATE OR REPLACE FUNCTION nexora_pair_high(a uuid, b uuid)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$ SELECT CASE WHEN a < b THEN b ELSE a END $$;

-- ---------------------------------------------------------------------------
-- Transactional outbox
--
-- Partitioned monthly so that reaping published rows is a partition drop rather
-- than a mass DELETE competing with autovacuum on the hottest write table.
-- ---------------------------------------------------------------------------

CREATE TABLE platform_outbox_event (
    id              uuid        NOT NULL,
    aggregate_type  varchar(64) NOT NULL,
    aggregate_id    uuid        NOT NULL,
    event_type      varchar(128) NOT NULL,
    schema_version  integer     NOT NULL DEFAULT 1,
    payload         jsonb       NOT NULL,
    actor_id        uuid            NULL,
    correlation_id  varchar(64)     NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    published_at    timestamptz     NULL,
    attempts        smallint    NOT NULL DEFAULT 0,
    last_error      varchar(1000)   NULL,

    -- The partition key must be part of the primary key.
    CONSTRAINT platform_outbox_event_pkey PRIMARY KEY (id, created_at),
    CONSTRAINT platform_outbox_event_attempts_sane CHECK (attempts >= 0 AND attempts <= 100)
) PARTITION BY RANGE (created_at);

COMMENT ON TABLE platform_outbox_event IS
    'Transactional outbox. A row is written in the same transaction as the state change it '
    'describes, which is what removes the lost-event gap. See adr/0008.';
COMMENT ON COLUMN platform_outbox_event.payload IS
    'Identifiers and immutable facts only. Never a mutable projection, never PII - events land in '
    'logs, DLQs and (later) Kafka retention. Enforced by EventPayloadPiiTest.';
COMMENT ON COLUMN platform_outbox_event.correlation_id IS
    'The X-Request-Id that caused this event, so a worker span is a child of the originating request.';

-- The drain query. Partial index: the vast majority of rows are published, and
-- the drain only ever looks at the ones that are not.
CREATE INDEX platform_outbox_event_unpublished_idx
    ON platform_outbox_event (created_at, id)
    WHERE published_at IS NULL;

-- For the reaper.
CREATE INDEX platform_outbox_event_published_idx
    ON platform_outbox_event (published_at)
    WHERE published_at IS NOT NULL;

CREATE INDEX platform_outbox_event_aggregate_idx
    ON platform_outbox_event (aggregate_type, aggregate_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Consumer idempotency
--
-- The entire at-least-once story. A consumer writes its (name, event_id) row in
-- the same transaction as its side effect; a duplicate delivery hits the primary
-- key and becomes a no-op rather than a double-send.
-- ---------------------------------------------------------------------------

CREATE TABLE platform_consumed_event (
    consumer_name varchar(128) NOT NULL,
    event_id      uuid         NOT NULL,
    consumed_at   timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT platform_consumed_event_pkey PRIMARY KEY (consumer_name, event_id)
);

COMMENT ON TABLE platform_consumed_event IS
    'Idempotency ledger. Written in the same transaction as the consumer side effect.';

CREATE INDEX platform_consumed_event_consumed_at_idx
    ON platform_consumed_event (consumed_at);

-- ---------------------------------------------------------------------------
-- Dead letter
--
-- Any row here means an event exhausted its retries and needs a human. The
-- alert fires on row count, not on rate: one stuck event is worth looking at.
-- ---------------------------------------------------------------------------

CREATE TABLE platform_dead_letter_event (
    id                uuid         NOT NULL PRIMARY KEY,
    original_event_id uuid         NOT NULL,
    consumer_name     varchar(128)     NULL,
    event_type        varchar(128) NOT NULL,
    aggregate_type    varchar(64)  NOT NULL,
    aggregate_id      uuid         NOT NULL,
    payload           jsonb        NOT NULL,
    error             text             NULL,
    attempts          smallint     NOT NULL,
    created_at        timestamptz  NOT NULL DEFAULT now(),
    resolved_at       timestamptz      NULL,
    resolved_by       uuid             NULL,
    resolution_note   varchar(1000)    NULL
);

COMMENT ON TABLE platform_dead_letter_event IS
    'Events that exhausted retries. Requires operator action; see RUNBOOKS.md RB-15.';

CREATE INDEX platform_dead_letter_event_unresolved_idx
    ON platform_dead_letter_event (created_at)
    WHERE resolved_at IS NULL;

-- ---------------------------------------------------------------------------
-- Idempotency records for unsafe HTTP writes
--
-- Scoped {actor, route, key} so one user's key can never collide with another's
-- (THREAT_MODEL.md T-33). The request fingerprint catches a client reusing a key
-- with a different body, which is a bug worth surfacing rather than silently
-- replaying the first response.
-- ---------------------------------------------------------------------------

CREATE TABLE platform_idempotency_record (
    actor_id            uuid         NOT NULL,
    route               varchar(200) NOT NULL,
    idempotency_key     varchar(128) NOT NULL,
    request_fingerprint bytea        NOT NULL,
    response_status     integer          NULL,
    response_body       jsonb            NULL,
    created_at          timestamptz  NOT NULL DEFAULT now(),
    completed_at        timestamptz      NULL,

    CONSTRAINT platform_idempotency_record_pkey
        PRIMARY KEY (actor_id, route, idempotency_key)
);

COMMENT ON TABLE platform_idempotency_record IS
    'Idempotency for unsafe writes, scoped per actor and route. Redis is the fast path; this table '
    'is the durable record so a Redis flush cannot turn a retry into a duplicate post.';

CREATE INDEX platform_idempotency_record_created_at_idx
    ON platform_idempotency_record (created_at);

-- ---------------------------------------------------------------------------
-- Partition provisioning
--
-- A missing future partition breaks INSERTs on every partitioned table, which
-- for security_audit_event means privileged staff actions start failing (by
-- design - see the AuditRequired post-condition). PartitionProvisioningWorker
-- keeps three months ahead; this function is what it calls, and it is also what
-- the migration uses to create the initial set.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION nexora_ensure_month_partition(
    parent_table text,
    month_start  date
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
    partition_name text;
    range_start    date := date_trunc('month', month_start)::date;
    range_end      date := (date_trunc('month', month_start) + interval '1 month')::date;
BEGIN
    partition_name := format('%s_p%s', parent_table, to_char(range_start, 'YYYYMM'));

    IF NOT EXISTS (
        SELECT 1 FROM pg_class WHERE relname = partition_name
    ) THEN
        EXECUTE format(
            'CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
            partition_name, parent_table, range_start, range_end
        );
    END IF;

    RETURN partition_name;
END;
$$;

COMMENT ON FUNCTION nexora_ensure_month_partition(text, date) IS
    'Idempotently creates a monthly RANGE partition. Called by PartitionProvisioningWorker.';

-- Create partitions for the previous month through three months ahead. The
-- previous month exists so that a backdated insert during a clock skew or a data
-- import does not fail.
DO $$
DECLARE
    offset_months integer;
BEGIN
    FOR offset_months IN -1..3 LOOP
        PERFORM nexora_ensure_month_partition(
            'platform_outbox_event',
            (date_trunc('month', now()) + (offset_months || ' month')::interval)::date
        );
    END LOOP;
END;
$$;
