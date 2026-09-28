-- ============================================================================
-- V1052 - Audit seal ledger (off-account archive of security_audit_event)
--
-- The hash chain on security_audit_event detects a row altered or removed in
-- place, but not rows removed from the END of a shard: the chain had no head
-- known independently of the database being checked (TODO.md, "The audit chain
-- has a verifier now, but no off-account archive"). AuditArchiveSealer now
-- seals each shard's rows, in contiguous batches that continue from the last
-- sealed row hash, into write-once objects in a separate archive bucket (S3
-- Object Lock, compliance mode, in a separate AWS account). Every seal's
-- manifest carries the previous seal's hash, so the seals form a chain of their
-- own.
--
-- This table is the ledger of those seals: one row per sealed batch. It is what
-- lets the verifier say "the database tip is behind the last sealed row" -
-- truncation - without reading the archive, and it is what the next seal chains
-- from. The archive, not this table, is the independent record: an operator who
-- can rewrite this database can also delete ledger rows, which the sealer then
-- detects as a write-once conflict in the archive and the verifier's optional
-- archive cross-check reports as a rollback.
--
-- Append-only, three ways, matching security_audit_event:
--   1. nexora_append_only_policy -> INSERT_ONLY (CREATE OR REPLACE below);
--   2. a BEFORE UPDATE OR DELETE trigger that always raises;
--   3. the seal-hash chain itself (prev_seal_hash -> seal_hash).
-- ============================================================================

CREATE TABLE IF NOT EXISTS security_audit_seal (
    shard_key       smallint     NOT NULL,
    -- 1-based, contiguous per shard. Also the archive object's name.
    seal_index      bigint       NOT NULL,
    from_seq        bigint       NOT NULL,
    to_seq          bigint       NOT NULL,
    first_event_id  uuid         NOT NULL,
    last_event_id   uuid         NOT NULL,
    row_count       integer      NOT NULL,
    -- row_hash of the row at to_seq: the head this seal anchors.
    last_row_hash   bytea        NOT NULL,
    -- seal_hash of seal_index - 1, or 32 zero bytes for the first seal.
    prev_seal_hash  bytea        NOT NULL,
    -- SHA-256 over the canonical manifest (AuditSealManifest), which commits to
    -- every column above plus batch_sha256 and sealed_at.
    seal_hash       bytea        NOT NULL,
    -- SHA-256 of the batch object's bytes.
    batch_sha256    bytea        NOT NULL,
    archive_bucket  varchar(255) NOT NULL,
    manifest_key    varchar(512) NOT NULL,
    batch_key       varchar(512) NOT NULL,
    sealed_at       timestamptz  NOT NULL,
    recorded_at     timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT security_audit_seal_pkey PRIMARY KEY (shard_key, seal_index),
    CONSTRAINT security_audit_seal_to_seq_key UNIQUE (shard_key, to_seq),
    CONSTRAINT security_audit_seal_index_positive CHECK (seal_index >= 1),
    CONSTRAINT security_audit_seal_range CHECK (from_seq >= 1 AND to_seq >= from_seq),
    CONSTRAINT security_audit_seal_count CHECK (row_count = to_seq - from_seq + 1),
    CONSTRAINT security_audit_seal_hash_lengths CHECK (
        octet_length(last_row_hash) = 32 AND octet_length(prev_seal_hash) = 32
        AND octet_length(seal_hash) = 32 AND octet_length(batch_sha256) = 32)
);

COMMENT ON TABLE security_audit_seal IS
    'Append-only ledger of sealed security_audit_event batches shipped to the off-account Object Lock '
    'archive (AuditArchiveSealer). One row per batch per shard; seals chain by prev_seal_hash. '
    'The verifier compares each shard''s DB tip with the latest seal: a tip behind to_seq is truncation.';

-- Protection layer 2, as on security_audit_event.
DROP TRIGGER IF EXISTS security_audit_seal_append_only ON security_audit_seal;
CREATE TRIGGER security_audit_seal_append_only
    BEFORE UPDATE OR DELETE ON security_audit_seal
    FOR EACH ROW EXECUTE FUNCTION nexora_forbid_mutation();

-- Protection layer 1: the V1050 policy, extended. Every earlier entry is kept
-- verbatim; the function is the single list, so replacing it is how a table is
-- added.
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
        WHEN 'moderation_decision'         THEN 'NO_DELETE'
        ELSE NULL
    END;
$$;

COMMENT ON FUNCTION nexora_append_only_policy(text) IS
    'Which tables nexora_app may not UPDATE and/or DELETE. Applied to parents and partitions by '
    'nexora_apply_append_only_grants(). Add a table here with CREATE OR REPLACE in a new migration. '
    'security_audit_seal added in V1052.';

SELECT nexora_apply_append_only_grants('public.security_audit_seal'::regclass);

COMMENT ON TABLE security_audit_event IS
    'Append-only. Four independent protections: (1) grants - nexora_app has INSERT/SELECT only, in '
    'force when the application connects as a non-owner member of nexora_app (V1050); (2) a BEFORE '
    'UPDATE OR DELETE trigger that always raises; (3) a per-shard SHA-256 hash chain; (4) sealed '
    'batches to S3 Object Lock in a separate AWS account, ledgered in security_audit_seal (V1052; '
    'active where nexora.audit.archive.enabled=true). Reads of this table are audited.';
