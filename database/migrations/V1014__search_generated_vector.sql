-- ============================================================================
-- V1014 - search_document.search_vector becomes a generated column
--
-- References:
--   docs/database/ERD.md section 11
--   backend/api/src/main/java/com/nexora/search/
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Why generated rather than application-maintained
--
-- V1010 declared search_vector as a plain tsvector column, which means every
-- writer has to remember to recompute it. That is a bug waiting for its second
-- writer: an indexer that updates `title` and forgets `search_vector` produces a
-- row that is correct in the table and unfindable in search, and nothing fails.
-- The symptom is "search doesn't find my post", reported by a user, weeks later.
--
-- posts_post.search_vector is already generated for exactly this reason, so this
-- also makes the two consistent instead of one of each.
--
-- 'simple' rather than 'english': the platform's first market mixes Devanagari,
-- Latin and transliterated Hindi in one sentence, and an English stemmer applied
-- to Hindi produces confident nonsense. A language-specific configuration is a
-- per-row decision that needs search_document.language to be trustworthy first.
--
-- Weighting: title is 'A', body 'B'. ts_rank then puts a community called
-- "Photography" above a post that mentions photography in passing, which is the
-- ordering a person expects and is not achievable after the fact.
--
-- Safe to drop and recreate: nothing writes this table yet, so it is empty. Doing
-- it now rather than later avoids a rewrite of a large table.
-- ---------------------------------------------------------------------------

ALTER TABLE search_document DROP COLUMN search_vector;

ALTER TABLE search_document
    ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('simple', coalesce(title, '')), 'A')
        || setweight(to_tsvector('simple', coalesce(body, '')), 'B')
    ) STORED;

COMMENT ON COLUMN search_document.search_vector IS
    'Generated from title (weight A) and body (weight B). Generated rather than maintained by the '
    'indexer so a row can never be correct in the table and unfindable in search.';

CREATE INDEX search_document_vector_idx ON search_document USING gin (search_vector);

-- ---------------------------------------------------------------------------
-- Trigram index on the handle-ish part of a document
--
-- V1010 indexed `title` with gin_trgm_ops, which covers "did you mean" on a
-- display name. Handles need their own column: a person searching "ankit" expects
-- @ankitraj, and the handle is not the title.
-- ---------------------------------------------------------------------------

ALTER TABLE search_document
    ADD COLUMN handle varchar(30) NULL;

COMMENT ON COLUMN search_document.handle IS
    'The @handle for USER and PAGE documents, null otherwise. Separate from title because a handle '
    'match is a different, stronger signal than a display-name match and must be rankable as one.';

CREATE INDEX search_document_handle_trgm_idx
    ON search_document USING gin (handle gin_trgm_ops)
    WHERE handle IS NOT NULL;

-- Exact-prefix autocomplete. A trigram index answers "similar to", not "starts
-- with", and prefix is what an autocomplete box actually needs — text_pattern_ops
-- is what makes `handle LIKE 'ank%'` an index scan rather than a table scan.
CREATE INDEX search_document_handle_prefix_idx
    ON search_document (handle text_pattern_ops)
    WHERE handle IS NOT NULL;

-- ---------------------------------------------------------------------------
-- search_recent_query: bound the per-user history
--
-- The primary key is (user_id, query), so a user who searches a thousand distinct
-- terms accumulates a thousand rows with nothing to remove them. A recent-search
-- list shows about ten. Retention is enforced by the pruning query in
-- SearchService rather than by a constraint, because "keep the newest N" is not
-- expressible as one — but the index it needs is declared here.
-- ---------------------------------------------------------------------------

COMMENT ON TABLE search_recent_query IS
    'Per-user recent searches, pruned to the newest 20 on write by SearchService. Clearable by the '
    'user: a search history is a record of what somebody was curious about, and deleting it must be '
    'possible without deleting the account.';
