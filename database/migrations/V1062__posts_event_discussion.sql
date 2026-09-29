-- =============================================================================
-- V1062 — Event discussion threads.
-- =============================================================================
-- An event's discussion (brief §24) is a thread of ordinary posts carrying the
-- event's id, the same way a community's posts carry community_id (V1005/V1021).
-- Reusing the post row is the point: a discussion entry gets comments, reactions,
-- reporting and moderation from the machinery every post already has, rather than
-- a parallel table that would need each of those reimplemented against it.
--
-- event_id is a raw uuid with no foreign key. MODULE_BOUNDARIES.md rule 4:
-- events_* is another module's schema slice. Visibility is enforced in the
-- application — PostVisibility's container stage asks events for the viewer's
-- standing (EventDiscussionAccess), in addition to the post's own audience.
--
-- One container per post. A post in an event is neither in a community nor
-- published as a page: both would give it a second, conflicting gate, and a page
-- cannot hold an RSVP. Refused in PostService first; this CHECK is the backstop.
-- NOT VALID then VALIDATE, so the lock taken while existing rows are checked is
-- the weaker SHARE UPDATE EXCLUSIVE — every existing row has event_id NULL and
-- passes trivially.
--
-- posts_post_event_thread_idx backs GET /api/v1/events/{eventId}/discussion:
-- newest first, keyset on (created_at, id). Partial on the thread predicate, so
-- it holds only discussion posts and costs nothing for the common post.
--
-- Adding a nullable column without a default is a catalogue-only change. No new
-- table: V1050's grants to nexora_app already cover posts_post.
-- =============================================================================
ALTER TABLE posts_post
    ADD COLUMN IF NOT EXISTS event_id uuid NULL;

ALTER TABLE posts_post
    ADD CONSTRAINT posts_post_event_exclusive CHECK (
        event_id IS NULL OR (community_id IS NULL AND author_page_id IS NULL)
    ) NOT VALID;

ALTER TABLE posts_post VALIDATE CONSTRAINT posts_post_event_exclusive;

CREATE INDEX IF NOT EXISTS posts_post_event_thread_idx
    ON posts_post (event_id, created_at DESC, id DESC)
    WHERE event_id IS NOT NULL AND deleted_at IS NULL AND state = 'PUBLISHED';

COMMENT ON COLUMN posts_post.event_id IS
    'The event whose discussion thread this post belongs to, or NULL. Raw uuid with no FK: events_* is '
    'another module''s schema slice (MODULE_BOUNDARIES.md rule 4). Gated by the event''s visibility IN '
    'ADDITION TO the audience; never fanned out to home feeds or indexed for search. V1062.';
