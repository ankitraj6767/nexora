-- ============================================================================
-- V1050 - Dedicated non-owner application role
--
-- The application now connects as a LOGIN role that is a member of `nexora_app`
-- (`nexora_api` locally; see infrastructure/docker/postgres) and is NOT the owner
-- of any table. Flyway keeps running as the owner (spring.flyway.user, from
-- NEXORA_DB_MIGRATION_USER). An owner cannot be revoked from, so until this
-- migration the REVOKE in V1011 bound nobody and the grant layer of the
-- append-only design was not in force (TODO.md, "Dedicated non-owner database
-- role").
--
-- What this migration does, in order:
--   1. makes sure `nexora_app` exists (V1011 already created it; re-asserted);
--   2. grants it DML on every existing table and sequence - never TRUNCATE,
--      REFERENCES or TRIGGER, and nothing on flyway_schema_history;
--   3. sets DEFAULT PRIVILEGES so tables and sequences the migration role creates
--      later are granted the same way without every migration remembering to;
--   4. narrows the append-only tables (see nexora_append_only_policy) on the
--      parent AND every partition, because a partition is a table in its own
--      right and a grant on it is checked on direct access to it;
--   5. replaces the two operations the application performs at runtime that need
--      ownership - creating a monthly partition and dropping an expired one - with
--      narrow SECURITY DEFINER functions owned by the migration role.
--
-- Deliberately idempotent: re-running any statement here is a no-op, so the
-- runbook can re-apply the grant section against a restored snapshot.
--
-- Schema: everything lives in `public` (Flyway's default schema here). The
-- functions pin search_path to `public, pg_temp`, and CREATE on `public` is
-- revoked from PUBLIC so the application role cannot plant objects in the path
-- a SECURITY DEFINER function resolves names through.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The group role
-- ---------------------------------------------------------------------------

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') THEN
        CREATE ROLE nexora_app NOLOGIN;
    END IF;
END;
$$;

-- The default on PostgreSQL 15+, stated for older servers and for a database
-- created from a template that still grants it. A WARNING, not an error, where
-- the migration role is not the schema owner.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO nexora_app;

-- ---------------------------------------------------------------------------
-- 2. Current objects
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nexora_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO nexora_app;

-- The migration history is the migration role's. An application that could
-- rewrite it could make Flyway skip or re-run a migration.
DO $$
BEGIN
    IF to_regclass('public.flyway_schema_history') IS NOT NULL THEN
        REVOKE ALL ON public.flyway_schema_history FROM nexora_app;
    END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Future objects
--
-- Applies to objects created by the role running this migration (the owner),
-- which is every later migration and every partition created through the
-- SECURITY DEFINER function below. Functions need nothing: EXECUTE defaults to
-- PUBLIC, and the two that must not be public are revoked explicitly.
-- ---------------------------------------------------------------------------

ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexora_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO nexora_app;

-- ---------------------------------------------------------------------------
-- 4. Append-only tables
--
-- The single list of tables whose rows the application may not change or
-- remove. A function rather than a table, so the application role cannot edit
-- the list; a later migration adds a table with CREATE OR REPLACE.
--
--   INSERT_ONLY - SELECT and INSERT only.
--   NO_DELETE   - SELECT, INSERT, UPDATE. For tables where a correction marks
--                 the original row (moderation_decision.reversed_at,
--                 confirmed_by) but a row must never disappear.
--
-- Chosen by reading every write path in backend/*/src/main:
--   security_audit_event        INSERT + SELECT (AuditWriter). Also has the
--                               BEFORE UPDATE OR DELETE trigger (V1008).
--   privacy_consent_record      INSERT + SELECT (ConsentLedgerStore). Erasure
--                               counts and retains it (PrivacyAccountErasure).
--   featureflags_config_history INSERT + SELECT (RuntimeConfigStore).
--   moderation_decision         INSERT + UPDATE (reversal, confirmation);
--                               erasure counts and retains it.
--
-- Foreign-key cascades are unaffected: PostgreSQL runs referential actions as
-- the owner of the referencing table, so deleting a moderation_case still
-- cascades to its decisions exactly as before.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION nexora_append_only_policy(table_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE table_name
        WHEN 'security_audit_event'        THEN 'INSERT_ONLY'
        WHEN 'privacy_consent_record'      THEN 'INSERT_ONLY'
        WHEN 'featureflags_config_history' THEN 'INSERT_ONLY'
        WHEN 'moderation_decision'         THEN 'NO_DELETE'
        ELSE NULL
    END;
$$;

COMMENT ON FUNCTION nexora_append_only_policy(text) IS
    'Which tables nexora_app may not UPDATE and/or DELETE. Applied to parents and partitions by '
    'nexora_apply_append_only_grants(). Add a table here with CREATE OR REPLACE in a new migration.';

-- Applies the policy to one table, or to every listed table and all of their
-- partitions when called with NULL. Idempotent.
CREATE OR REPLACE FUNCTION nexora_apply_append_only_grants(target regclass DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    rel      record;
    policy   text;
    applied  integer := 0;
BEGIN
    FOR rel IN
        -- Every table in public together with the top-most ancestor that names
        -- its policy: a partition inherits its parent's.
        WITH RECURSIVE lineage(relid, root) AS (
            SELECT c.oid, c.oid
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public'
               AND c.relkind IN ('r', 'p')
               AND NOT c.relispartition
            UNION ALL
            SELECT i.inhrelid, l.root
              FROM pg_inherits i
              JOIN lineage l ON l.relid = i.inhparent
        )
        SELECT l.relid::regclass AS relation, root.relname AS root_name
          FROM lineage l
          JOIN pg_class root ON root.oid = l.root
         WHERE (target IS NULL OR l.relid = target::oid)
    LOOP
        policy := nexora_append_only_policy(rel.root_name);
        CONTINUE WHEN policy IS NULL;

        EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', rel.relation);
        EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON %s FROM nexora_app',
                       rel.relation);
        IF policy = 'INSERT_ONLY' THEN
            EXECUTE format('GRANT SELECT, INSERT ON %s TO nexora_app', rel.relation);
        ELSIF policy = 'NO_DELETE' THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %s TO nexora_app', rel.relation);
        END IF;
        applied := applied + 1;
    END LOOP;
    RETURN applied;
END;
$$;

COMMENT ON FUNCTION nexora_apply_append_only_grants(regclass) IS
    'Narrows nexora_app on append-only tables and their partitions. Run by V1050 and by '
    'nexora_ensure_month_partition for each partition it creates. Not executable by nexora_app.';

REVOKE ALL ON FUNCTION nexora_apply_append_only_grants(regclass) FROM PUBLIC;

SELECT nexora_apply_append_only_grants();

-- ---------------------------------------------------------------------------
-- 5. Runtime DDL, narrowed
--
-- The application performs exactly two operations that need ownership, both
-- from backend/platform/.../persistence:
--   * PartitionProvisioningWorker and AnalyticsEventStore create next months'
--     partitions through nexora_ensure_month_partition (CREATE TABLE ...
--     PARTITION OF needs ownership of the parent).
--   * PartitionRetentionWorker drops expired partitions (DROP TABLE needs
--     ownership of the partition).
--
-- Both become SECURITY DEFINER functions owned by the migration role, with
-- search_path pinned and their inputs checked against the catalogue, and
-- EXECUTE granted to nexora_app only. The alternative - giving the application
-- the migration credentials for these jobs - would hand it the ability to run
-- any DDL at all to perform two statements.
--
-- What the functions let the application do that its grants do not:
--   ensure: add an empty monthly partition to an existing monthly-partitioned
--           table. Nothing else.
--   drop:   remove a monthly partition of a table it may already DELETE from.
--           Refused for every table in nexora_append_only_policy, so the audit
--           log, the consent ledger and the decision history cannot be dropped
--           a partition at a time either.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION nexora_ensure_month_partition(
    parent_table text,
    month_start  date
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    partition_name text;
    range_start    date := date_trunc('month', month_start)::date;
    range_end      date := (date_trunc('month', month_start) + interval '1 month')::date;
BEGIN
    -- Only an existing range-partitioned table in this schema. Refuses anything
    -- else before any DDL is composed from the argument.
    IF NOT EXISTS (
        SELECT 1
          FROM pg_partitioned_table pt
          JOIN pg_class c     ON c.oid = pt.partrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = parent_table
           AND pt.partstrat = 'r'
    ) THEN
        RAISE EXCEPTION 'nexora_ensure_month_partition: % is not a range-partitioned table', parent_table
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    partition_name := format('%s_p%s', parent_table, to_char(range_start, 'YYYYMM'));

    IF NOT EXISTS (
        SELECT 1
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = partition_name
    ) THEN
        EXECUTE format(
            'CREATE TABLE public.%I PARTITION OF public.%I FOR VALUES FROM (%L) TO (%L)',
            partition_name, parent_table, range_start, range_end
        );
        -- Default privileges granted nexora_app full DML on the new partition;
        -- narrow it again if the parent is append-only.
        PERFORM nexora_apply_append_only_grants(format('public.%I', partition_name)::regclass);
    END IF;

    RETURN partition_name;
END;
$$;

COMMENT ON FUNCTION nexora_ensure_month_partition(text, date) IS
    'Idempotently creates a monthly RANGE partition. SECURITY DEFINER (V1050) so the non-owner '
    'application role can call it; accepts only existing range-partitioned tables in public. '
    'Called by PartitionProvisioningWorker and AnalyticsEventStore.';

REVOKE ALL ON FUNCTION nexora_ensure_month_partition(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION nexora_ensure_month_partition(text, date) TO nexora_app;

CREATE OR REPLACE FUNCTION nexora_drop_month_partition(
    parent_table   text,
    partition_name text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF nexora_append_only_policy(parent_table) IS NOT NULL THEN
        RAISE EXCEPTION 'nexora_drop_month_partition: % is append-only; its partitions are never dropped',
            parent_table
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- The monthly naming scheme nexora_ensure_month_partition produces, and
    -- nothing else. Checked before the catalogue so a malformed name never
    -- reaches a query plan, let alone DDL.
    IF partition_name IS NULL
       OR parent_table IS NULL
       OR left(partition_name, length(parent_table) + 2) <> parent_table || '_p'
       OR substr(partition_name, length(parent_table) + 3) !~ '^[0-9]{6}$' THEN
        RAISE EXCEPTION 'nexora_drop_month_partition: % is not a monthly partition name of %',
            partition_name, parent_table
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- Absent: nothing to do. Reported rather than raised so a retried run is a no-op.
    IF NOT EXISTS (
        SELECT 1
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = partition_name
    ) THEN
        RETURN false;
    END IF;

    -- Present, so it must be a direct partition of the named parent.
    IF NOT EXISTS (
        SELECT 1
          FROM pg_inherits i
          JOIN pg_class child  ON child.oid  = i.inhrelid
          JOIN pg_class parent ON parent.oid = i.inhparent
          JOIN pg_namespace n  ON n.oid = parent.relnamespace
         WHERE n.nspname = 'public'
           AND parent.relname = parent_table
           AND child.relname = partition_name
    ) THEN
        RAISE EXCEPTION 'nexora_drop_month_partition: % is not a partition of %',
            partition_name, parent_table
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    EXECUTE format('DROP TABLE public.%I', partition_name);
    RETURN true;
END;
$$;

COMMENT ON FUNCTION nexora_drop_month_partition(text, text) IS
    'Drops one monthly partition of a non-append-only table. SECURITY DEFINER (V1050) for '
    'PartitionRetentionWorker; refuses every table named by nexora_append_only_policy.';

REVOKE ALL ON FUNCTION nexora_drop_month_partition(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION nexora_drop_month_partition(text, text) TO nexora_app;

-- ---------------------------------------------------------------------------
-- The table comment V1011 wrote described a grant layer that was not in force.
-- ---------------------------------------------------------------------------

COMMENT ON TABLE security_audit_event IS
    'Append-only. Four independent protections: (1) grants - nexora_app has INSERT/SELECT only, in '
    'force when the application connects as a non-owner member of nexora_app (V1050); (2) a BEFORE '
    'UPDATE OR DELETE trigger that always raises; (3) a per-shard SHA-256 hash chain; (4) sealed '
    'batches to S3 Object Lock in a separate AWS account (planned). Reads of this table are audited.';
