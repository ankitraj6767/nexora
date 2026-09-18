-- ============================================================================
-- V1023 - Dead-letter deduplication and work-queue indexes
--
-- platform_dead_letter_event has existed since V1001 with a comment promising
-- that "any row here means an event exhausted its retries and needs a human".
-- Nothing ever wrote a row, so the promise was never tested and the table had
-- no constraint expressing what a duplicate would be.
--
-- DeadLetterRecorder now writes it, which makes two properties load-bearing:
-- one entry per (event, consumer), and a cheap unresolved-queue read.
--
-- References:
--   docs/architecture/adr/0008-transactional-outbox.md
--   docs/architecture/EVENT_CATALOG.md section 4.1
--   docs/operations/RUNBOOKS.md RB-15
--   docs/operations/OBSERVABILITY.md section 7.1
-- ============================================================================

-- ---------------------------------------------------------------------------
-- One entry per (original event, consumer)
--
-- The drain worker reaches the exhaustion branch inside its batch transaction,
-- so a crash between the dead-letter insert and the batch commit brings the
-- same event back to the same branch on the next tick. DeadLetterRecorder
-- checks for an existing row first; this index is what makes the check
-- trustworthy when two worker instances cross the cap on the same row at the
-- same moment and both see "not there".
--
-- NULLS NOT DISTINCT is the point of using PostgreSQL 15+ here. consumer_name
-- is NULL for an event that failed before reaching any handler (an unparseable
-- payload), and under the default NULLS DISTINCT every retry of that case would
-- insert another row: SQL considers NULL <> NULL, so the unique index would not
-- see them as duplicates. That is the one path guaranteed to repeat, because an
-- unparseable payload is deterministic.
-- ---------------------------------------------------------------------------

-- Defensive: if a row somehow predates this index, collapse duplicates before
-- the unique index is built, keeping the earliest. A no-op on every real
-- deployment, because nothing has ever written to this table.
DELETE FROM platform_dead_letter_event d
 WHERE EXISTS (
     SELECT 1 FROM platform_dead_letter_event keep
      WHERE keep.original_event_id = d.original_event_id
        AND keep.consumer_name IS NOT DISTINCT FROM d.consumer_name
        AND (keep.created_at, keep.id) < (d.created_at, d.id)
 );

CREATE UNIQUE INDEX platform_dead_letter_event_origin_consumer_key
    ON platform_dead_letter_event (original_event_id, consumer_name)
    NULLS NOT DISTINCT;

COMMENT ON INDEX platform_dead_letter_event_origin_consumer_key IS
    'One dead letter per (event, consumer). NULLS NOT DISTINCT so the null-consumer case - an event '
    'that failed before reaching a handler - also deduplicates. See DeadLetterRecorder.';

-- ---------------------------------------------------------------------------
-- Work-queue reads
--
-- The V1001 index (created_at) WHERE resolved_at IS NULL already serves the
-- oldest-first drain and the unresolved count. What it does not serve is the
-- question an operator actually asks during an incident - "which handler is
-- broken" - which groups by consumer.
-- ---------------------------------------------------------------------------

CREATE INDEX platform_dead_letter_event_unresolved_consumer_idx
    ON platform_dead_letter_event (consumer_name, event_type, created_at)
    WHERE resolved_at IS NULL;

COMMENT ON INDEX platform_dead_letter_event_unresolved_consumer_idx IS
    'Grouped unresolved counts per consumer and event type, for the operations dashboard.';

-- ---------------------------------------------------------------------------
-- Resolution must be attributed
--
-- resolved_at, resolved_by and resolution_note are three independent nullable
-- columns, which permits a resolved row with no operator and no note - and the
-- only way anybody would notice is by reading a work queue that had quietly
-- emptied itself. A CHECK makes the three move together.
--
-- The note is deliberately NOT required: some entries are resolved by the
-- obvious ("handler fixed in #482, replayed"), and forcing prose produces
-- "done". The actor is required, because an unattributed resolution is
-- indistinguishable from nobody having looked.
-- ---------------------------------------------------------------------------

ALTER TABLE platform_dead_letter_event
    ADD CONSTRAINT platform_dead_letter_event_resolution_attributed
        CHECK (
            (resolved_at IS NULL AND resolved_by IS NULL AND resolution_note IS NULL)
            OR (resolved_at IS NOT NULL AND resolved_by IS NOT NULL)
        );

COMMENT ON CONSTRAINT platform_dead_letter_event_resolution_attributed
    ON platform_dead_letter_event IS
    'A resolved entry names who resolved it. An unresolved one carries no resolution fields at all, '
    'so the unresolved predicate and the resolution fields can never disagree.';
