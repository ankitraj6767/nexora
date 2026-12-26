-- Account erasure deletes the author's own comment rows. Other authors' replies must
-- survive. Preserve the existing thread depth/root and ordinary-reader ancestry gate;
-- never promote an orphaned reply to top-level or reconstruct deleted history.
-- The FK still validates every non-null parent on creation. Erasing a parent clears
-- only that reference; a depth>0 row with a missing parent remains an orphan.
ALTER TABLE comments_comment
    DROP CONSTRAINT comments_comment_parent_comment_id_fkey,
    DROP CONSTRAINT comments_comment_root_consistency,
    ADD CONSTRAINT comments_comment_parent_comment_id_fkey
        FOREIGN KEY (parent_comment_id) REFERENCES comments_comment(id) ON DELETE SET NULL,
    ADD CONSTRAINT comments_comment_root_consistency CHECK (
        (depth = 0 AND parent_comment_id IS NULL AND root_comment_id IS NULL)
        OR (depth > 0 AND root_comment_id IS NOT NULL)
    );
