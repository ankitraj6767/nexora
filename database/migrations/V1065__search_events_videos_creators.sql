-- =============================================================================
-- V1065 — Global search: events, videos, creators and post filters.
-- =============================================================================
-- References:
--   backend/api/src/main/java/com/nexora/events/  (GET /api/v1/events/search)
--   backend/api/src/main/java/com/nexora/search/  (/search/videos, /search/creators,
--                                                  post filters, people filters)
--
-- Events are searched by the events module itself, the same way communities and
-- pages are: a generated tsvector on the owning table plus a trigram index for
-- partial words. They are NOT copied into search_document. An event's audience
-- can be COMMUNITY or invite-only, and the gate that answers either question
-- (EventGate) lives in `events`; an EVENT row in the universal index could only
-- be gated by importing that module into `search`, which is the dependency the
-- boundary table exists to stop.
--
-- search_document gains three denormalised facts, each a pre-filter and never an
-- authorization decision (every candidate still passes the same gate as before):
--
--   media_kind    POST rows: 'SHORT_VIDEO' | 'VIDEO' | 'IMAGE' | NULL (no media).
--                 Drives /search/videos and the posts `hasMedia` filter. A post
--                 with any video attachment is 'VIDEO' even if it also carries
--                 images — "a post with one video is a video post"
--                 (media.api.MediaAccess#kindsOf).
--   verified      USER rows: profiles_profile.is_verified, for `verified=true`.
--   account_kind  USER rows: 'CREATOR' | 'BUSINESS' | NULL (personal). Derived
--                 from the live CREATOR/BUSINESS role grants — the grant that
--                 actually unlocks creator tooling — falling back to
--                 identity_user.account_type. Drives /search/creators.
--
-- Backfill: the columns are filled from the owning tables below so existing
-- documents are filterable on release. People are re-derived continuously by
-- SearchReconciliationWorker anyway; posts are only re-indexed on PostCreated /
-- PostUnarchived, so without the backfill no pre-existing video would ever be
-- findable under Videos.
--
-- No new table, so no grant change: nexora_app already has DML on
-- search_document and events_event (V1050).
--
-- events_event gains a STORED generated column, which rewrites the table. It is
-- small (bounded per host per day by EventService.MAX_PER_DAY) and this runs in
-- the migration's own transaction, so the rewrite is taken here rather than on a
-- larger table later.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Events: full-text and partial-word search
--
-- Weights: title 'A', location 'B', description 'C'. "Jaipur" should rank an
-- event held in Jaipur above one whose description mentions it in passing.
-- 'simple' configuration for the same reason as V1014: mixed-script text and an
-- English stemmer produce confident nonsense.
-- ---------------------------------------------------------------------------
ALTER TABLE events_event
    ADD COLUMN IF NOT EXISTS search_vector tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('simple', coalesce(title, '')), 'A')
        || setweight(to_tsvector('simple', coalesce(location_name, '')), 'B')
        || setweight(to_tsvector('simple', coalesce(description, '')), 'C')
    ) STORED;

COMMENT ON COLUMN events_event.search_vector IS
    'Generated from title (A), location_name (B) and description (C). Read only by '
    'EventRepository.search*; a candidate set that EventGate filters per viewer.';

-- Partial on state: a cancelled event is never a search result, so it does not
-- need to be in the index.
CREATE INDEX IF NOT EXISTS events_event_search_idx
    ON events_event USING gin (search_vector)
    WHERE state <> 'CANCELLED';

-- "meet" should find "Meetup": a tsquery matches whole words, a trigram index
-- answers LIKE '%meet%'. lower() so the predicate the repository writes is the
-- expression indexed.
CREATE INDEX IF NOT EXISTS events_event_title_trgm_idx
    ON events_event USING gin (lower(title) gin_trgm_ops)
    WHERE state <> 'CANCELLED';

-- ---------------------------------------------------------------------------
-- 2. search_document: media kind, verified, account kind
-- ---------------------------------------------------------------------------
ALTER TABLE search_document
    ADD COLUMN IF NOT EXISTS media_kind   varchar(16) NULL,
    ADD COLUMN IF NOT EXISTS verified     boolean     NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS account_kind varchar(16) NULL;

ALTER TABLE search_document
    DROP CONSTRAINT IF EXISTS search_document_media_kind_valid;
ALTER TABLE search_document
    ADD CONSTRAINT search_document_media_kind_valid
        CHECK (media_kind IS NULL OR media_kind IN ('SHORT_VIDEO', 'VIDEO', 'IMAGE'));

ALTER TABLE search_document
    DROP CONSTRAINT IF EXISTS search_document_account_kind_valid;
ALTER TABLE search_document
    ADD CONSTRAINT search_document_account_kind_valid
        CHECK (account_kind IS NULL OR account_kind IN ('CREATOR', 'BUSINESS'));

COMMENT ON COLUMN search_document.media_kind IS
    'POST only: SHORT_VIDEO | VIDEO | IMAGE, null for a post without media. Pre-filter for '
    '/search/videos and hasMedia; the content gate still runs on every candidate.';
COMMENT ON COLUMN search_document.verified IS
    'USER only: profiles_profile.is_verified at index time. A filter, not a badge source of truth.';
COMMENT ON COLUMN search_document.account_kind IS
    'USER only: CREATOR | BUSINESS from live role grants (or identity_user.account_type), null '
    'for a personal account. Pre-filter for /search/creators; PROFILE_SEARCHABILITY still applies.';

-- Videos tab and recency sort: newest video posts first without scanning every
-- POST document. The full-text predicate narrows first; this serves the
-- recency ordering and the media filter together.
CREATE INDEX IF NOT EXISTS search_document_post_media_recent_idx
    ON search_document (media_kind, created_at DESC, entity_id DESC)
    WHERE entity_type = 'POST';

CREATE INDEX IF NOT EXISTS search_document_user_kind_idx
    ON search_document (account_kind)
    WHERE entity_type = 'USER' AND account_kind IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Backfill
-- ---------------------------------------------------------------------------
UPDATE search_document d
   SET media_kind = CASE
           WHEN p.kind = 'SHORT_VIDEO' THEN 'SHORT_VIDEO'
           WHEN p.kind = 'VIDEO' OR EXISTS (
                    SELECT 1 FROM posts_media pm
                      JOIN media_asset a ON a.id = pm.media_asset_id
                     WHERE pm.post_id = p.id AND a.kind = 'VIDEO') THEN 'VIDEO'
           WHEN EXISTS (SELECT 1 FROM posts_media pm WHERE pm.post_id = p.id) THEN 'IMAGE'
           ELSE NULL
       END
  FROM posts_post p
 WHERE d.entity_type = 'POST'
   AND d.entity_id = p.id;

UPDATE search_document d
   SET verified = p.is_verified
  FROM profiles_profile p
 WHERE d.entity_type = 'USER'
   AND d.entity_id = p.user_id
   AND d.verified IS DISTINCT FROM p.is_verified;

UPDATE search_document d
   SET account_kind = CASE
           WHEN EXISTS (SELECT 1 FROM identity_user_role r
                         WHERE r.user_id = u.id AND r.role = 'BUSINESS'
                           AND (r.expires_at IS NULL OR r.expires_at > now()))
                OR u.account_type IN ('BUSINESS', 'ORGANIZATION') THEN 'BUSINESS'
           WHEN EXISTS (SELECT 1 FROM identity_user_role r
                         WHERE r.user_id = u.id AND r.role = 'CREATOR'
                           AND (r.expires_at IS NULL OR r.expires_at > now()))
                OR u.account_type = 'CREATOR' THEN 'CREATOR'
           ELSE NULL
       END
  FROM identity_user u
 WHERE d.entity_type = 'USER'
   AND d.entity_id = u.id;
