-- =============================================================================
-- V1082 — Consent and moderation retention sweeps.
--
-- PRIVACY_MODEL.md §7 names ConsentRetentionWorker and ModerationRetentionWorker.
-- Neither existed, so the published horizons were descriptions of nothing.
--
-- The application role cannot DELETE privacy_consent_record (INSERT_ONLY) or
-- moderation_decision (NO_DELETE). These SECURITY DEFINER functions are the only
-- delete path, and each one encodes the horizon rather than accepting a table
-- name. EXECUTE is granted to nexora_app only.
--
-- Child-safety cases, MINOR_SAFETY / LEGAL_ORDERS queues, IMMEDIATE escalation
-- and LAW_ENFORCEMENT_REFERRAL decisions are never auto-deleted (§7).
-- A row that belongs to a deleted account is also held until five years after
-- the tombstone, which is the period the deletion notice states.
-- =============================================================================

CREATE TABLE privacy_retention_audit (
    id              uuid         NOT NULL PRIMARY KEY,
    job_name        varchar(64)  NOT NULL,
    started_at      timestamptz  NOT NULL,
    finished_at     timestamptz  NOT NULL,
    rows_deleted    integer      NOT NULL,
    detail          jsonb        NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT privacy_retention_audit_rows_nonneg CHECK (rows_deleted >= 0)
);

CREATE TABLE moderation_retention_audit (
    id              uuid         NOT NULL PRIMARY KEY,
    job_name        varchar(64)  NOT NULL,
    started_at      timestamptz  NOT NULL,
    finished_at     timestamptz  NOT NULL,
    rows_deleted    integer      NOT NULL,
    detail          jsonb        NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT moderation_retention_audit_rows_nonneg CHECK (rows_deleted >= 0)
);

COMMENT ON TABLE privacy_retention_audit IS
    'Append-only record of consent retention passes. Counts only; no consent values.';
COMMENT ON TABLE moderation_retention_audit IS
    'Append-only record of moderation retention passes. Counts only; no case content.';

CREATE OR REPLACE FUNCTION nexora_forbid_retention_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER privacy_retention_audit_append_only
    BEFORE UPDATE OR DELETE ON privacy_retention_audit
    FOR EACH ROW EXECUTE FUNCTION nexora_forbid_retention_audit_mutation();

CREATE TRIGGER moderation_retention_audit_append_only
    BEFORE UPDATE OR DELETE ON moderation_retention_audit
    FOR EACH ROW EXECUTE FUNCTION nexora_forbid_retention_audit_mutation();

REVOKE UPDATE, DELETE, TRUNCATE ON privacy_retention_audit FROM nexora_app;
REVOKE UPDATE, DELETE, TRUNCATE ON moderation_retention_audit FROM nexora_app;
GRANT SELECT, INSERT ON privacy_retention_audit TO nexora_app;
GRANT SELECT, INSERT ON moderation_retention_audit TO nexora_app;

-- Consent: 5 years after withdrawal (PRIVACY_MODEL.md §7), and 5 years after
-- account deletion for rows the erasure saga retained.
CREATE OR REPLACE FUNCTION nexora_purge_expired_consent(batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    deleted integer := 0;
    cutoff  timestamptz := now() - interval '5 years';
BEGIN
    IF batch IS NULL OR batch < 1 OR batch > 1000 THEN
        RAISE EXCEPTION 'consent retention batch must be between 1 and 1000';
    END IF;

    WITH doomed AS (
        SELECT c.id
          FROM privacy_consent_record c
         WHERE (
                -- Deleted account: the ledger is kept five years from the tombstone.
                c.user_id IS NOT NULL
                AND EXISTS (
                    SELECT 1 FROM identity_user_tombstone t
                     WHERE t.user_id = c.user_id
                       AND t.deleted_at <= cutoff
                )
                AND NOT EXISTS (SELECT 1 FROM identity_user u WHERE u.id = c.user_id)
              )
            OR (
                -- Live or device-only subject: every row for a purpose whose latest
                -- decision is a withdrawal older than five years.
                EXISTS (
                    SELECT 1
                      FROM privacy_consent_record latest
                     WHERE latest.purpose = c.purpose
                       AND latest.user_id IS NOT DISTINCT FROM c.user_id
                       AND latest.device_id_hash IS NOT DISTINCT FROM c.device_id_hash
                       AND latest.decision = 'WITHDRAWN'
                       AND latest.decided_at <= cutoff
                       AND NOT EXISTS (
                            SELECT 1 FROM privacy_consent_record newer
                             WHERE newer.purpose = latest.purpose
                               AND newer.user_id IS NOT DISTINCT FROM latest.user_id
                               AND newer.device_id_hash IS NOT DISTINCT FROM latest.device_id_hash
                               AND (newer.decided_at, newer.id) > (latest.decided_at, latest.id)
                       )
                )
                AND (c.user_id IS NULL OR EXISTS (SELECT 1 FROM identity_user u WHERE u.id = c.user_id))
              )
         ORDER BY c.decided_at, c.id
         LIMIT batch
    )
    DELETE FROM privacy_consent_record r
     USING doomed
     WHERE r.id = doomed.id;

    GET DIAGNOSTICS deleted = ROW_COUNT;
    RETURN deleted;
END;
$$;

CREATE OR REPLACE FUNCTION nexora_moderation_case_protected(case_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM moderation_case c
         WHERE c.id = case_id
           AND (
                c.reason IN ('CHILD_SAFETY', 'TERRORISM_OR_VIOLENT_EXTREMISM', 'UNDERAGE_USER')
                OR c.queue_name IN ('MINOR_SAFETY', 'LEGAL_ORDERS', 'SEV_CRITICAL')
                OR c.escalation_flag = 'IMMEDIATE'
                OR EXISTS (
                    SELECT 1 FROM moderation_decision d
                     WHERE d.case_id = c.id
                       AND d.action = 'LAW_ENFORCEMENT_REFERRAL'
                )
           )
    );
$$;

-- Reports: 3 years from case closure. Strikes: 3 years after expiry.
-- Appeals, cases and decisions: 5 years. Protected cases are skipped.
CREATE OR REPLACE FUNCTION nexora_purge_expired_moderation(batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    deleted integer := 0;
    n integer;
    report_cutoff timestamptz := now() - interval '3 years';
    strike_cutoff timestamptz := now() - interval '3 years';
    case_cutoff   timestamptz := now() - interval '5 years';
    hold_cutoff   timestamptz := now() - interval '5 years';
BEGIN
    IF batch IS NULL OR batch < 1 OR batch > 1000 THEN
        RAISE EXCEPTION 'moderation retention batch must be between 1 and 1000';
    END IF;

    -- A deleted account's enforcement history is held five years from the tombstone,
    -- even when the ordinary case clock would otherwise allow an earlier delete.
    WITH doomed AS (
        SELECT r.id
          FROM moderation_report r
          JOIN moderation_case c ON c.id = r.case_id
         WHERE c.closed_at IS NOT NULL
           AND c.closed_at <= report_cutoff
           AND NOT nexora_moderation_case_protected(c.id)
           AND (
                r.reporter_id IS NULL
                OR NOT EXISTS (SELECT 1 FROM identity_user_tombstone t WHERE t.user_id = r.reporter_id)
                OR EXISTS (SELECT 1 FROM identity_user_tombstone t
                            WHERE t.user_id = r.reporter_id AND t.deleted_at <= hold_cutoff)
           )
         ORDER BY c.closed_at, r.id
         LIMIT batch
    )
    DELETE FROM moderation_report r USING doomed WHERE r.id = doomed.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    deleted := deleted + n;

    WITH doomed AS (
        SELECT s.id
          FROM moderation_strike s
         WHERE s.expires_at <= strike_cutoff
           AND (
                NOT EXISTS (SELECT 1 FROM identity_user_tombstone t WHERE t.user_id = s.user_id)
                OR EXISTS (SELECT 1 FROM identity_user_tombstone t
                            WHERE t.user_id = s.user_id AND t.deleted_at <= hold_cutoff)
           )
           AND (
                s.decision_id IS NULL
                OR NOT EXISTS (
                    SELECT 1 FROM moderation_decision d
                     WHERE d.id = s.decision_id
                       AND nexora_moderation_case_protected(d.case_id)
                )
           )
         ORDER BY s.expires_at, s.id
         LIMIT batch
    )
    DELETE FROM moderation_strike s USING doomed WHERE s.id = doomed.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    deleted := deleted + n;

    WITH doomed AS (
        SELECT a.id
          FROM moderation_appeal a
          JOIN moderation_decision d ON d.id = a.decision_id
         WHERE COALESCE(a.decided_at, a.created_at) <= case_cutoff
           AND NOT nexora_moderation_case_protected(d.case_id)
           AND (
                NOT EXISTS (SELECT 1 FROM identity_user_tombstone t WHERE t.user_id = a.appellant_id)
                OR EXISTS (SELECT 1 FROM identity_user_tombstone t
                            WHERE t.user_id = a.appellant_id AND t.deleted_at <= hold_cutoff)
           )
         ORDER BY COALESCE(a.decided_at, a.created_at), a.id
         LIMIT batch
    )
    DELETE FROM moderation_appeal a USING doomed WHERE a.id = doomed.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    deleted := deleted + n;

    -- Closed cases past five years from decision. Cascades remaining reports,
    -- evidence, decisions and appeals that were not already removed above.
    WITH doomed AS (
        SELECT c.id
          FROM moderation_case c
         WHERE c.status IN ('DECIDED', 'CLOSED')
           AND c.decided_at IS NOT NULL
           AND c.decided_at <= case_cutoff
           AND NOT nexora_moderation_case_protected(c.id)
           AND (
                c.subject_user_id IS NULL
                OR NOT EXISTS (SELECT 1 FROM identity_user_tombstone t WHERE t.user_id = c.subject_user_id)
                OR EXISTS (SELECT 1 FROM identity_user_tombstone t
                            WHERE t.user_id = c.subject_user_id AND t.deleted_at <= hold_cutoff)
           )
         ORDER BY c.decided_at, c.id
         LIMIT batch
    )
    DELETE FROM moderation_case c USING doomed WHERE c.id = doomed.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    deleted := deleted + n;

    RETURN deleted;
END;
$$;

REVOKE ALL ON FUNCTION nexora_purge_expired_consent(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION nexora_purge_expired_moderation(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION nexora_moderation_case_protected(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION nexora_purge_expired_consent(integer) TO nexora_app;
GRANT EXECUTE ON FUNCTION nexora_purge_expired_moderation(integer) TO nexora_app;
