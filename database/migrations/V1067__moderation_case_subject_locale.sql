-- =============================================================================
-- V1067 - Server-side queue filters: subject country and language on a case;
--         per-subject report browse index
--
-- GET /api/v1/moderation/queues/{queueName}/cases now filters on the server
-- (QueueFilter): minimum severity, reason, target type, and the subject's
-- declared country and language. The first three are case columns already.
-- The last two are copied onto the case when it is opened (ReportService,
-- StaffCaseService) from the subject's own account settings, read through
-- identity.api.AccountDirectory - the moderation module never queries
-- identity_* (MODULE_BOUNDARIES.md rule 1), so it keeps its own copy.
--
-- What the columns hold:
--   subject_country   ISO-3166 alpha-2, upper case, from Account.countryCode.
--                     NULL when the account never supplied one - frequent.
--   subject_language  the primary language subtag of Account.locale, lower
--                     case ('hi' for 'hi-IN'). NULL when unset or malformed.
--
-- A snapshot at case creation, on purpose: routing a case to reviewers who read
-- its language should not change because the subject edited their settings
-- mid-review. Not backfilled: filling earlier cases would mean a migration in
-- moderation reading identity's tables, which is the coupling the columns exist
-- to avoid. Cases opened before this migration have NULLs and match no country
-- or language filter; the console says so.
--
-- The country is personal data. Filtering on it needs users:pii:read:case as
-- well as the queue read (QueueFilter), because a filter that returns a case is
-- an answer about the subject's country. It is never returned in CaseSummary.
--
-- Both are copies of values the account's own export already carries (identity),
-- and moderation's export does not select moderation_case, so neither is added
-- there. Ordinary DML columns; nexora_append_only_policy is unchanged.
-- =============================================================================

ALTER TABLE moderation_case
    ADD COLUMN IF NOT EXISTS subject_country  varchar(2) NULL,
    ADD COLUMN IF NOT EXISTS subject_language varchar(8) NULL;

ALTER TABLE moderation_case
    ADD CONSTRAINT moderation_case_subject_country_format
        CHECK (subject_country IS NULL OR subject_country ~ '^[A-Z]{2}$'),
    ADD CONSTRAINT moderation_case_subject_language_format
        CHECK (subject_language IS NULL OR subject_language ~ '^[a-z]{2,3}$');

COMMENT ON COLUMN moderation_case.subject_country IS
    'Subject''s declared ISO-3166 alpha-2 country at case creation (AccountDirectory.Account.countryCode). '
    'Queue filter only; filtering needs users:pii:read:case. NULL when unknown. V1067.';
COMMENT ON COLUMN moderation_case.subject_language IS
    'Primary language subtag of the subject''s locale at case creation. Queue filter only. NULL when '
    'unknown. V1067.';

-- The queue peek reads one queue's claimable cases in claim order; the filters
-- narrow that set. Partial on the claimable statuses, matching the peek's own
-- predicate (ModerationQueryStore.queuePage).
CREATE INDEX IF NOT EXISTS moderation_case_queue_locale_idx
    ON moderation_case (queue_name, subject_language, subject_country)
    WHERE status IN ('OPEN', 'REOPENED');

-- GET /api/v1/moderation/reports?subjectUserId= - the reports against one
-- account, newest first, keyset on (created_at DESC, id DESC). The existing
-- report indexes are by case, reporter and target, none by subject.
CREATE INDEX IF NOT EXISTS moderation_report_subject_created_idx
    ON moderation_report (target_user_id, created_at DESC, id DESC)
    WHERE target_user_id IS NOT NULL;
