-- =============================================================================
-- V1039 — Link previews get a writer.
--
-- posts_link_preview (V1005) has existed with no producer. PostCreated now enqueues
-- the post's first http(s) link (LinkPreviewEnqueuer), and LinkPreviewWorker fetches
-- it through platform.http.SafeHttpClient and fills the row in. Three things the V1005
-- shape could not express:
-- ============================================================================

-- 1. The image as a URL. V1005 anticipated re-hosting the og:image as a media asset
--    (image_media_id). That is exactly the proxying the design refuses: our servers would
--    fetch arbitrary third-party images, and every served copy would be ours to answer
--    for. The client loads the site's own URL, which is https-only and length-bounded by
--    the writer. image_media_id stays, unused, rather than being dropped from a table
--    other environments may already hold rows in.
ALTER TABLE posts_link_preview
    ADD COLUMN image_url       varchar(2048) NULL,
    -- 2. Retry bookkeeping for the worker's claim. A claim pushes next_attempt_at out by
    --    a lease, so a crashed worker's rows come back on their own; attempts caps the
    --    retries before the row is settled as FAILED.
    ADD COLUMN attempts        smallint     NOT NULL DEFAULT 0,
    ADD COLUMN next_attempt_at timestamptz      NULL;

ALTER TABLE posts_link_preview
    ADD CONSTRAINT posts_link_preview_image_https
        CHECK (image_url IS NULL OR image_url LIKE 'https://%');

-- The worker's claim: PENDING rows whose lease has lapsed, oldest first.
CREATE INDEX IF NOT EXISTS posts_link_preview_pending_idx
    ON posts_link_preview (created_at) WHERE fetch_status = 'PENDING';

-- 3. Which post shows which preview. One per post (its first link); many posts share
--    one preview row, because the row is keyed by the URL's hash and a popular link is
--    fetched once rather than once per post that carries it.
CREATE TABLE posts_post_link_preview (
    post_id    uuid        NOT NULL PRIMARY KEY REFERENCES posts_post(id) ON DELETE CASCADE,
    preview_id uuid        NOT NULL REFERENCES posts_link_preview(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE posts_post_link_preview IS
    'The unfurled first link of a post. Written after commit from posts.PostCreated; read in one batch per '
    'page by PostService.project. Carries no user column: erased with the post by cascade.';

CREATE INDEX IF NOT EXISTS posts_post_link_preview_preview_idx ON posts_post_link_preview (preview_id);
