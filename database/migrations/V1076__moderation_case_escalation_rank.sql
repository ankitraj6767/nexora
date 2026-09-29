-- =============================================================================
-- V1076 - Claim order: an explicit escalation rank instead of a text sort
--
-- The claim query (CaseRepository.claimNext), the peek (peekQueue), and the
-- console's queue pages (ModerationQueryStore.queuePage / queueCases) all
-- ordered by escalation_flag DESC. The flag is text, and 'NONE' > 'IMMEDIATE'
-- as text, so DESC put every ordinary case AHEAD of the child-safety and
-- terrorism cases the flag exists to put first. V1008's claim index encoded the
-- same order, so the plan was an index scan straight to the wrong case.
--
-- escalation_rank is a stored generated column so the order is data, not a
-- repeated CASE expression that each query (JPQL and JDBC) would have to spell
-- identically for an expression index to match:
--
--   0  IMMEDIATE   claimed first, ahead of any priority score
--   1  NONE
--
-- Ascending rank is the claim order. CaseEntity.Escalation.queueRank() mirrors
-- it in Java for the keyset cursor (QueueBrowseService); CHECK
-- moderation_case_escalation_valid (V1008) keeps the flag to those two values,
-- and the ELSE branch ranks any future value after IMMEDIATE rather than
-- before it.
--
-- The claim index is replaced by one on the rank with the same trailing keys
-- plus the id tiebreak the keyset compares, still partial on the claimable
-- statuses (the claim and peek predicate). Adding a stored generated column
-- rewrites moderation_case once; the table is small next to content tables.
-- No grant change: ordinary column, and a generated column cannot be written by
-- anybody, nexora_app included.
-- =============================================================================
ALTER TABLE moderation_case
    ADD COLUMN IF NOT EXISTS escalation_rank smallint
        GENERATED ALWAYS AS (CASE escalation_flag WHEN 'IMMEDIATE' THEN 0 ELSE 1 END) STORED;
COMMENT ON COLUMN moderation_case.escalation_rank IS
    'Claim-order rank of escalation_flag: 0 IMMEDIATE, 1 NONE. Ascending is the claim order '
    '(CaseRepository.claimNext, peekQueue, ModerationQueryStore). Generated; never written. V1076.';
CREATE INDEX IF NOT EXISTS moderation_case_claim_rank_idx
    ON moderation_case (queue_name, escalation_rank ASC, priority_score DESC,
                        sla_deadline ASC, created_at ASC, id ASC)
    WHERE status IN ('OPEN', 'REOPENED');
DROP INDEX IF EXISTS moderation_case_claim_idx;
