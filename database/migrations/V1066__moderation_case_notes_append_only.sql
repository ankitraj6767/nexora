-- =============================================================================
-- V1066 - Reviewer case notes: append-only, keyset-paged
--
-- moderation_case_note (V1036) has held staff-raised case notes since it was
-- created. It now also backs the reviewer notes panel on a case
-- (GET/POST /api/v1/moderation/cases/{caseId}/notes, CaseNoteService): short,
-- attributed working notes visible to anybody who can read the case.
--
-- A note is a record of what a reviewer knew and said at the time. Editing one
-- afterwards would let the record of a decision's reasoning be rewritten after
-- the decision, so notes are append-only - a correction is a new note:
--
--   1. nexora_append_only_policy -> INSERT_ONLY (CREATE OR REPLACE below; every
--      earlier entry kept verbatim, V1052 being the last to replace it);
--   2. a BEFORE UPDATE trigger that always raises (nexora_forbid_mutation, V1001).
--
-- Deliberately no BEFORE DELETE trigger. The row's lifetime is its case's
-- (ON DELETE CASCADE, V1036), cases are retained through account erasure
-- (ModerationAccountErasure), and a DELETE trigger would turn the one
-- legitimate removal - a case deleted by the owner role - into a failure.
-- nexora_app loses DELETE through the grant layer, and PostgreSQL runs the
-- cascade as the referencing table's owner, so the cascade is unaffected.
--
-- Reads are keyset-paged on (created_at, id) oldest first, per case. The V1036
-- index (case_id, created_at) lacks the id tiebreak the cursor compares, so it
-- is replaced by one that has it.
-- =============================================================================

ALTER TABLE moderation_case_note
    ADD CONSTRAINT moderation_case_note_body_present CHECK (length(btrim(body)) > 0);

CREATE INDEX IF NOT EXISTS moderation_case_note_case_keyset_idx
    ON moderation_case_note (case_id, created_at, id);

DROP INDEX IF EXISTS moderation_case_note_case_idx;

COMMENT ON TABLE moderation_case_note IS
    'Append-only staff notes on a moderation case: staff-raised case notes, escalation notes and reviewer '
    'working notes (kind COMMENT). Visible to readers of the case, never to the subject or a reporter. '
    'nexora_app may SELECT and INSERT only (V1066); UPDATE always raises.';

-- Protection layer 2.
DROP TRIGGER IF EXISTS moderation_case_note_no_update ON moderation_case_note;
CREATE TRIGGER moderation_case_note_no_update
    BEFORE UPDATE ON moderation_case_note
    FOR EACH ROW EXECUTE FUNCTION nexora_forbid_mutation();

-- Protection layer 1: the V1050 policy, extended.
CREATE OR REPLACE FUNCTION nexora_append_only_policy(table_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE table_name
        WHEN 'security_audit_event'        THEN 'INSERT_ONLY'
        WHEN 'security_audit_seal'         THEN 'INSERT_ONLY'
        WHEN 'privacy_consent_record'      THEN 'INSERT_ONLY'
        WHEN 'featureflags_config_history' THEN 'INSERT_ONLY'
        WHEN 'moderation_case_note'        THEN 'INSERT_ONLY'
        WHEN 'moderation_decision'         THEN 'NO_DELETE'
        ELSE NULL
    END;
$$;

COMMENT ON FUNCTION nexora_append_only_policy(text) IS
    'Which tables nexora_app may not UPDATE and/or DELETE. Applied to parents and partitions by '
    'nexora_apply_append_only_grants(). Add a table here with CREATE OR REPLACE in a new migration. '
    'security_audit_seal added in V1052; moderation_case_note in V1066.';

SELECT nexora_apply_append_only_grants('public.moderation_case_note'::regclass);
