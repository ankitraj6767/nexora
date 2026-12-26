-- Optional, immutable reference to a GIF claimed by this comment's owner in
-- the same transaction through the media module. No cross-module FK or
-- historical backfill: text-only rows retain a NULL reference.
ALTER TABLE comments_comment ADD COLUMN gif_media_id uuid NULL;

-- An asset cannot be represented as the attachment of two distinct comments.
CREATE UNIQUE INDEX comments_comment_gif_media_unique
    ON comments_comment(gif_media_id) WHERE gif_media_id IS NOT NULL;
