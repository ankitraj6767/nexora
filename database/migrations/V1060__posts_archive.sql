-- =============================================================================
-- V1060 — Post archive.
-- =============================================================================
-- Archiving hides a post from everybody but its author without deleting it; an
-- unarchive puts it back. A timestamp rather than a new posts_post.state value on
-- purpose: state is the publication lifecycle (SCHEDULED, PENDING_APPROVAL,
-- PUBLISHED) and every listing index is partial on state = 'PUBLISHED'. An archived
-- post is still published — it keeps its created_at, counters, comments and its
-- place in the author's history — and a separate column means unarchive is a
-- single NULL write rather than a state transition every CHECK has to learn.
--
-- Enforcement is in the application (PostVisibility withholds it from non-authors
-- through the same stage as a scheduled post; every listing query also filters
-- archived_at IS NULL). The existing listing indexes are not rebuilt: archived
-- rows are a small minority and the extra predicate is a cheap heap filter.
--
-- posts_post_author_archived_idx backs GET /api/v1/posts/archived — the author's
-- own archive, newest archive first, keyset on (archived_at, id). Partial, so it
-- holds only archived rows and costs nothing for the common post.
--
-- Adding a nullable column without a default is a catalogue-only change. No new
-- table: V1050's grants to nexora_app already cover posts_post.
-- =============================================================================
ALTER TABLE posts_post
    ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS posts_post_author_archived_idx
    ON posts_post (author_id, archived_at DESC, id DESC)
    WHERE archived_at IS NOT NULL AND deleted_at IS NULL;

COMMENT ON COLUMN posts_post.archived_at IS
    'When the author archived the post; NULL when not archived. Archived posts are visible only to their '
    'author and excluded from feeds, timelines, tabs, hashtag timelines and search. V1060.';
