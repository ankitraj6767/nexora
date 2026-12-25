-- Serialize concurrent deletion scheduling at the database boundary. A historical terminal
-- request must not prevent someone from requesting deletion again; exports are independent.
-- Never infer which duplicate is safe to keep: an IN_PROGRESS request may already have
-- erased data. Fail the migration transaction without changing any ledger rows, and have an
-- operator reconcile duplicates against account state and deletion history before retrying.
LOCK TABLE privacy_data_request IN SHARE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM privacy_data_request
        WHERE request_type = 'DELETION'
          AND status IN ('RECEIVED', 'VERIFIED', 'IN_PROGRESS')
        GROUP BY user_id
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Multiple open account deletion requests prevent safe migration'
            USING HINT = 'Reconcile the deletion ledger against account and erasure history, then retry; do not automatically cancel either request.';
    END IF;
END;
$$;

CREATE UNIQUE INDEX privacy_data_request_one_open_deletion_idx
    ON privacy_data_request (user_id)
    WHERE request_type = 'DELETION'
      AND status IN ('RECEIVED', 'VERIFIED', 'IN_PROGRESS');
