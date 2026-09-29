-- =============================================================================
-- V1081 — Indexes for the staff content browser (GET /moderation/content/{type}).
-- =============================================================================
-- The browser lists every row of a content type newest first, whatever its
-- audience or state, keyset-paged on (created_at DESC, id DESC) by the owning
-- module's *StaffListing port. Posts, comments and short videos already have a
-- full created_at index (V1069) and an author-led one, which serve both the
-- unfiltered page and the author filter.
--
-- The other three did not. Every created_at index on stories_story is led by
-- author_id, and pages_page and communities_community had none at all, so an
-- unfiltered page was a sort of the whole table. One full index each, with the
-- id tie-break the keyset predicate compares. None is partial: the browser's
-- point is to reach deleted, expired and private rows the product's own
-- indexes deliberately leave out.
--
-- Plain CREATE INDEX (not CONCURRENTLY) because Flyway runs each migration in a
-- transaction, matching every other index migration in this directory. No
-- table or grant changes.
-- =============================================================================
CREATE INDEX IF NOT EXISTS stories_story_staff_list_idx
    ON stories_story (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS pages_page_staff_list_idx
    ON pages_page (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS communities_community_staff_list_idx
    ON communities_community (created_at DESC, id DESC);
