-- =============================================================================
-- V1058 — Story highlights, story poll votes, and story replies in messaging.
-- =============================================================================
-- stories_highlight / stories_highlight_item
--   A highlight is a named, ordered collection of the owner's own stories that
--   outlives the 24-hour window. Items reference stories_story directly, so an
--   expired or archived story stays readable *through the highlight* — and only
--   through it. Nothing is copied: the read path re-gates every item at read time
--   against the highlight's audience AND the story's own audience (the narrower
--   wins), plus blocks and safety labels (StoryVisibility.visibleInHighlight).
--   A deleted story drops out of every highlight without a write here: the gate
--   refuses deleted rows, and the item row goes with the story by cascade when
--   retention or erasure hard-deletes it.
--
--   The archive worker (StoryExpiryWorker.archiveOld) keeps the media attached
--   for a story that is in any highlight; removing it from the last highlight
--   releases the asset (StoryHighlightService).
--
--   position is dense per owner (0..n-1) and per highlight. The per-owner unique
--   constraint is DEFERRABLE so a reorder can rewrite every row in one
--   transaction without an intermediate collision.
--
-- stories_poll_vote
--   One vote per (sticker, voter), enforced by the primary key. A story poll's
--   options live in the sticker payload (see stories_sticker), so option_index
--   is 0..3 — the most a POLL sticker may carry (StoryStickerRules). Counts are
--   derived by GROUP BY at read time; there is no denormalised counter because a
--   poll lives as long as its story and is read by one author.
--
-- messaging_message.story_id
--   The reference a STORY_REPLY message carries. No foreign key: messaging and
--   stories are separate modules (MODULE_BOUNDARIES.md rule 3) and a reply must
--   survive the story's hard-delete as "replied to a story". The CHECK keeps the
--   reference and the kind consistent in the one direction that matters: a
--   story_id is only ever carried by a STORY_REPLY.
--
-- None of these is append-only. Default privileges (V1050) give nexora_app DML;
-- nexora_append_only_policy is unchanged. Erasure: StoriesAccountErasure removes
-- highlights by owner (items cascade) and votes by voter; votes on the account's
-- own stories cascade with the stories.
-- =============================================================================

CREATE TABLE stories_highlight (
    id             uuid         NOT NULL PRIMARY KEY,
    owner_id       uuid         NOT NULL,
    title          varchar(40)  NOT NULL,
    cover_story_id uuid             NULL REFERENCES stories_story(id) ON DELETE SET NULL,
    position       integer      NOT NULL,
    audience       varchar(16)  NOT NULL DEFAULT 'FOLLOWERS',
    created_at     timestamptz  NOT NULL DEFAULT now(),
    updated_at     timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT stories_highlight_title_not_blank CHECK (length(btrim(title)) > 0),
    CONSTRAINT stories_highlight_position_non_negative CHECK (position >= 0),
    -- The same four a story may carry (stories_story_audience_valid), for the same reasons.
    CONSTRAINT stories_highlight_audience_valid CHECK (audience IN (
        'PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS'
    )),
    CONSTRAINT stories_highlight_position_unique UNIQUE (owner_id, position)
        DEFERRABLE INITIALLY DEFERRED
);

COMMENT ON TABLE stories_highlight IS
    'Story highlights: named, ordered collections of the owner''s stories that outlive expiry. Items are '
    're-gated at read time by the highlight audience, the story audience, blocks and labels. V1058.';

CREATE TRIGGER stories_highlight_touch
    BEFORE UPDATE ON stories_highlight
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

CREATE TABLE stories_highlight_item (
    highlight_id uuid        NOT NULL REFERENCES stories_highlight(id) ON DELETE CASCADE,
    story_id     uuid        NOT NULL REFERENCES stories_story(id) ON DELETE CASCADE,
    position     integer     NOT NULL,
    added_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT stories_highlight_item_pkey PRIMARY KEY (highlight_id, story_id),
    CONSTRAINT stories_highlight_item_position_non_negative CHECK (position >= 0)
);

CREATE INDEX stories_highlight_item_order_idx
    ON stories_highlight_item (highlight_id, position, story_id);
-- "Is this story in any highlight?" — the archive worker's media-retention check, and the
-- release check when a story leaves its last highlight.
CREATE INDEX stories_highlight_item_story_idx ON stories_highlight_item (story_id);

COMMENT ON TABLE stories_highlight_item IS
    'A story in a highlight. Cascades with the highlight and with the story''s hard-delete. V1058.';

CREATE TABLE stories_poll_vote (
    sticker_id   uuid        NOT NULL REFERENCES stories_sticker(id) ON DELETE CASCADE,
    story_id     uuid        NOT NULL REFERENCES stories_story(id) ON DELETE CASCADE,
    voter_id     uuid        NOT NULL,
    option_index smallint    NOT NULL,
    voted_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT stories_poll_vote_pkey PRIMARY KEY (sticker_id, voter_id),
    CONSTRAINT stories_poll_vote_option_range CHECK (option_index BETWEEN 0 AND 3)
);

CREATE INDEX stories_poll_vote_tally_idx ON stories_poll_vote (sticker_id, option_index);
CREATE INDEX stories_poll_vote_voter_idx ON stories_poll_vote (voter_id, voted_at DESC);

COMMENT ON TABLE stories_poll_vote IS
    'One vote per viewer per story poll sticker. Counts are shown to the author and to people who voted. V1058.';

ALTER TABLE messaging_message
    ADD COLUMN story_id uuid NULL;

ALTER TABLE messaging_message
    ADD CONSTRAINT messaging_message_story_reference_kind
    CHECK (story_id IS NULL OR kind = 'STORY_REPLY');

COMMENT ON COLUMN messaging_message.story_id IS
    'The story a STORY_REPLY answers (POST /stories/{id}/replies). No FK: stories is another module and a reply '
    'outlives the story. V1058.';
