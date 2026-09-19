-- ============================================================================
-- V1025 - Stories: the denormalised reaction counter that made STORY reachable
--
-- V1005 created `reactions_reaction` with a check constraint that has always
-- permitted 'STORY':
--
--     CONSTRAINT reactions_reaction_target_valid CHECK (target_type IN (
--         'POST', 'COMMENT', 'STORY', 'MESSAGE', 'SHORT_VIDEO'))
--
-- and `ReactionTarget.STORY` has carried its own not-found code since the enum
-- was written. What was missing was not storage. `ReactableTarget.adjustCounter`
-- is not optional — every resolver must keep a cheap count on the content row so
-- that rendering a tray of frames does not mean summing shards per frame — and
-- `stories_story` had no column to put it in. So `STORY` stayed on the
-- not-implemented list and `PUT /api/v1/reactions/STORY/{id}` answered 501.
--
-- This is the same shape as V1015 did for messages, and the comment there is
-- worth not repeating in full: the single `reactions_reaction` table is what
-- gives every target type the PUT-is-idempotent and change-of-type-replaces
-- behaviour for free. A stories-specific reaction table would have been a second
-- dialect for clients to learn and a second place for those semantics to drift.
--
-- Note what this migration does NOT do: it adds nothing for SHORT_VIDEO. That is
-- deliberate and is documented on `ReactionTarget.SHORT_VIDEO` — a short video is
-- a surface over a companion post, and the client reacts to `postId`. A
-- short-video counter here would be a second place a short video's reactions
-- live, and the visible symptom would be a reaction that succeeds and then shows
-- a count of zero, because ShortVideoView reads its count off the post.
--
-- References:
--   docs/database/ERD.md section 7
--   backend/api/.../reactions/api/ReactionTarget.java
--   backend/api/.../stories/domain/StoryReactableTarget.java
-- ============================================================================

-- ---------------------------------------------------------------------------
-- The counter
--
-- reactions_counter_shard stays authoritative for a contended story; this column
-- is the cheap read. `NOT NULL DEFAULT 0` so every existing row is correct
-- immediately: a story that predates this migration has no reactions, because
-- there was no route by which one could have been created.
--
-- The CHECK mirrors messaging_message's. It is worth having rather than trusting
-- the application: `adjustCounter(-1)` is called on every un-react, and a counter
-- that can go negative turns one accounting mistake into a permanently wrong
-- number that reads as a product bug rather than as a constraint violation
-- somebody would have investigated.
-- ---------------------------------------------------------------------------

ALTER TABLE stories_story
    ADD COLUMN reaction_count integer NOT NULL DEFAULT 0;

ALTER TABLE stories_story
    ADD CONSTRAINT stories_story_reaction_count_non_negative
    CHECK (reaction_count >= 0);

COMMENT ON COLUMN stories_story.reaction_count IS
    'Denormalised count maintained by StoryReactableTarget.adjustCounter. '
    'reactions_counter_shard remains authoritative; this exists so projecting a set of frames does '
    'not sum shards per frame.';

-- ---------------------------------------------------------------------------
-- Reading one viewer's own reactions across a set of stories
--
-- StoryProjector calls ReactionService.ownReactionsAmong for the whole set in one
-- query, which filters on (target_type, actor_id, target_id IN (...)).
--
-- No index is added here, and that is a decision rather than an omission:
-- reactions_reaction already carries a unique constraint on
-- (target_type, target_id, actor_id) enforcing the one-reaction-per-actor rule,
-- and that index serves this predicate. Recorded so the next person reading the
-- projector does not add a redundant one.
-- ---------------------------------------------------------------------------

-- No DDL in this section by design.
