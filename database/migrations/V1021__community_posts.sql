-- ---------------------------------------------------------------------------
-- Community posts
--
-- Turns `posts_post.community_id` from a column nothing writes into the thing
-- that makes a community a place rather than a container. The column, and the
-- feed index over it, have existed since V1005; what was missing was somewhere
-- for a post awaiting a community's approval to sit.
--
-- Why a new state rather than a boolean
-- -------------------------------------
-- `posts_post_state_valid` had no approval state, so a post held for review
-- would have had to be PUBLISHED-and-flagged. That is the wrong shape: every
-- read path in the product treats PUBLISHED as "visible", so a held post would
-- have been in feeds and in search while awaiting a decision, and each of those
-- paths would have needed to learn about a second column. A state the existing
-- `state = 'PUBLISHED'` predicates already exclude is one change here instead of
-- four changes spread across modules.
--
-- What is deliberately NOT changed
-- --------------------------------
-- `posts_post_audience_valid` is untouched, and no `COMMUNITY` audience value is
-- added. The audience set is closed at six values by
-- CANONICAL_DECISIONS.md section 6, and community membership is not a seventh
-- audience: it is an *additional* gate that composes with whichever audience the
-- author chose. Making it an audience value would make the two mutually
-- exclusive, because an audience *replaces* the tier check rather than adding to
-- it -- so a PUBLIC post in a RESTRICTED community would be world-readable,
-- which is precisely the leak the community's visibility rule exists to prevent.
--
-- `community_id` still has no foreign key. MODULE_BOUNDARIES.md rule 4: a
-- cross-module reference is a raw uuid, because `communities_*` is another
-- module's schema slice.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- The approval state
--
-- PostgreSQL has no "alter check constraint", so this is a drop and re-add. Safe
-- to run against live data: the new set is a strict superset of the old one, so
-- no existing row can violate it.
-- ---------------------------------------------------------------------------
ALTER TABLE posts_post DROP CONSTRAINT posts_post_state_valid;

ALTER TABLE posts_post ADD CONSTRAINT posts_post_state_valid CHECK (state IN (
    'DRAFT', 'AWAITING_MEDIA', 'PUBLISHED', 'SCHEDULED', 'PENDING_APPROVAL'
));

-- A post can only be awaiting a community's approval if it is in a community.
-- Without this the state is reachable for an ordinary post, where nothing would
-- ever approve it — the post would be invisible to everybody including its
-- author's own timeline reads, with no queue anywhere that lists it.
ALTER TABLE posts_post ADD CONSTRAINT posts_post_pending_needs_community CHECK (
    state <> 'PENDING_APPROVAL' OR community_id IS NOT NULL
);

-- ---------------------------------------------------------------------------
-- The approval queue index
--
-- `posts_post_community_feed_idx` from V1005 carries `state = 'PUBLISHED'` in its
-- predicate, so it cannot serve this read at all. Partial on exactly the
-- predicate the moderator's queue uses, which is the standard V1005 set.
--
-- Ascending on created_at, unlike the feed index: a queue is worked oldest-first,
-- because the person who has waited longest should be decided first. Same
-- ordering the community join-request queue already uses.
-- ---------------------------------------------------------------------------
CREATE INDEX posts_post_community_pending_idx
    ON posts_post (community_id, created_at)
    WHERE deleted_at IS NULL AND state = 'PENDING_APPROVAL' AND community_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- The author's own view of their held posts
--
-- An author must be able to see that their own post is waiting, or a community
-- with approval on looks like it silently discards posts. Keyed by author rather
-- than by community because that is the question the author's own surface asks:
-- "what of mine is waiting, anywhere".
-- ---------------------------------------------------------------------------
CREATE INDEX posts_post_author_pending_idx
    ON posts_post (author_id, created_at DESC)
    WHERE deleted_at IS NULL AND state = 'PENDING_APPROVAL';

COMMENT ON COLUMN posts_post.community_id IS
    'The community this post belongs to, or NULL for an ordinary post. Raw uuid with no FK: '
    'communities_* is another module''s schema slice (MODULE_BOUNDARIES.md rule 4). A post with a '
    'community_id is gated by community membership IN ADDITION TO its audience, never instead of it.';
