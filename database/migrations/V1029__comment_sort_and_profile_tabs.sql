-- ============================================================================
-- V1029: comment sort orders, and the two profile tabs (media, tagged)
--
-- Indexes only. No column changes, no data changes.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Comment sort orders
--
-- GET /posts/{id}/comments gained sort = OLDEST | NEWEST | MOST_LIKED | RELEVANT with a keyset cursor on
-- (sort value, created_at, id). The V1005 indexes cannot serve those queries: they are partial on
-- state = 'PUBLISHED', and the thread read deliberately fetches HELD and HIDDEN rows too (a held comment is
-- visible to its own author, so the row has to be fetched to know whether to show it). A partial index whose
-- predicate the query does not imply is not an index the planner may use.
--
-- Both are partial on the predicate every sorted read carries, including pinned_at IS NULL: the pinned root is
-- fetched separately and must never reappear lower down.
--
-- One (post_id, created_at, id) index serves OLDEST and NEWEST, scanned forwards and backwards.
-- ---------------------------------------------------------------------------

CREATE INDEX comments_comment_post_root_order_idx
    ON comments_comment (post_id, created_at, id)
    WHERE deleted_at IS NULL AND depth = 0 AND pinned_at IS NULL;

CREATE INDEX comments_comment_post_root_liked_idx
    ON comments_comment (post_id, reaction_count DESC, created_at DESC, id DESC)
    WHERE deleted_at IS NULL AND depth = 0 AND pinned_at IS NULL;

-- RELEVANT's "did the post author reply under this root" lookup: root ids for one author, one query per page.
CREATE INDEX comments_comment_root_author_idx
    ON comments_comment (root_comment_id, author_id)
    WHERE deleted_at IS NULL AND state = 'PUBLISHED' AND root_comment_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Profile tab: tagged (posts that mention the account)
--
-- posts_entity_mention_idx (V1005) is on target_user_id alone. The tagged tab joins from the mention to the
-- post and pages by the post's (created_at, id), so carrying post_id in the index makes the join index-only on
-- this side. Resolved mentions only: an unresolved mention is plain text and tags nobody.
-- ---------------------------------------------------------------------------

CREATE INDEX posts_entity_resolved_mention_idx
    ON posts_entity (target_user_id, post_id)
    WHERE kind = 'MENTION' AND resolved AND target_user_id IS NOT NULL;

-- The media tab reads the author timeline index (posts_post_author_timeline_idx) and probes posts_media by
-- post_id, which posts_media_post_order_idx already serves. A tie-broken keyset needs the id in the author
-- index, so the tab gets its own.
CREATE INDEX posts_post_author_keyset_idx
    ON posts_post (author_id, created_at DESC, id DESC)
    WHERE deleted_at IS NULL AND state = 'PUBLISHED';
