-- Add the exact tuple keyset used by the signed published-page timeline.
-- Retain posts_post_page_idx for legacy queries and other page reads.
CREATE INDEX posts_post_page_timeline_keyset_idx
    ON posts_post (author_page_id, created_at DESC, id DESC)
    WHERE author_page_id IS NOT NULL AND deleted_at IS NULL
      AND state = 'PUBLISHED' AND archived_at IS NULL;
