-- =============================================================================
-- V1063 — Community pinned posts.
-- =============================================================================
-- A community's moderators and owner may pin a small number of the community's
-- posts to the top of its page (brief §22, "pinned content"). The cap is
-- configuration (nexora.posts.community-pins.max-per-community, default 3) and is
-- enforced in CommunityPinService rather than here, so changing it is not a
-- migration.
--
-- Owned by posts, not communities: a pin is a statement about a post, it has to
-- be checked against the post's own community and state, and communities must
-- not import posts. community_id is therefore a raw uuid with no FK
-- (MODULE_BOUNDARIES.md rule 4), while post_id is a real FK with ON DELETE
-- CASCADE — both rows are ours, and a hard-deleted post takes its pin with it. A
-- soft-deleted or archived post keeps its row but neither renders nor counts
-- toward the cap: every read joins posts_post on the live predicate.
--
-- pinned_by is nullable so account erasure can drop the attribution without
-- unpinning (PostAccountErasure). The action itself is recorded in the
-- community's moderation log (communities_moderation_log, actions POST_PINNED /
-- POST_UNPINNED — varchar with no CHECK, so no change is needed there).
--
-- New table: V1050's default privileges give nexora_app DML on it.
-- =============================================================================
CREATE TABLE IF NOT EXISTS posts_community_pin (
    community_id uuid        NOT NULL,
    post_id      uuid        NOT NULL REFERENCES posts_post (id) ON DELETE CASCADE,
    pinned_by    uuid        NULL,
    pinned_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT posts_community_pin_pk PRIMARY KEY (community_id, post_id)
);

-- The community page's read: this community's pins, most recently pinned first.
CREATE INDEX IF NOT EXISTS posts_community_pin_order_idx
    ON posts_community_pin (community_id, pinned_at DESC);

-- A post is pinned in at most the one community it belongs to; the reverse lookup
-- also serves the ON DELETE CASCADE from posts_post.
CREATE UNIQUE INDEX IF NOT EXISTS posts_community_pin_post_uidx
    ON posts_community_pin (post_id);

-- Erasure nullifies by the pinning moderator.
CREATE INDEX IF NOT EXISTS posts_community_pin_pinned_by_idx
    ON posts_community_pin (pinned_by)
    WHERE pinned_by IS NOT NULL;

COMMENT ON TABLE posts_community_pin IS
    'Posts pinned to the top of a community by its moderators or owner. At most '
    'nexora.posts.community-pins.max-per-community live pins per community (enforced in '
    'CommunityPinService). community_id is a raw uuid (MODULE_BOUNDARIES.md rule 4). V1063.';
