-- ============================================================================
-- V1015 - Messaging: reaction storage reconciled, denormalised counter added
--
-- V1007 created `messaging_reaction` (PK message_id, actor_id) at the same time
-- as V1005 created `reactions_reaction` with a check constraint that already
-- permits 'MESSAGE':
--
--     CONSTRAINT reactions_reaction_target_valid CHECK (target_type IN (
--         'POST', 'COMMENT', 'STORY', 'MESSAGE', 'SHORT_VIDEO'))
--
-- So two tables were both entitled to hold a reaction to a message, and neither
-- had any code. That is the worst version of scaffolding: whichever one the
-- messaging module happened to pick, the other would have stayed in the schema
-- looking like a feature, and a later reader would have had no way to tell which
-- was authoritative.
--
-- Resolved in favour of `reactions_reaction`, because the reactions module states
-- the reason explicitly (ReactionTarget's class comment):
--
--     "One table serves every target type rather than a reactions table per
--      content type: the write path, the sharded counters, the one-per-actor rule
--      and the idempotent-replace semantics are identical everywhere, and
--      duplicating them five times is five places for them to drift."
--
-- Routing messages through it means a message reaction gets the PUT-is-idempotent
-- behaviour and the type-change-replaces behaviour for free, and `/api/v1/reactions/
-- MESSAGE/{id}` behaves exactly like the POST and COMMENT forms rather than being a
-- second dialect a client has to learn.
--
-- Two consequences, handled below:
--   1. `reactions` calls ReactableTarget.adjustCounter to keep a cheap count on the
--      content row. messaging_message had no such column, so it is added.
--   2. messaging_reaction becomes dead. It is dropped rather than left in place.
--      Safe: no code has ever written it (the module did not exist until this
--      change), so it is provably empty in every environment.
--
-- References:
--   docs/database/ERD.md section 7
--   backend/api/.../reactions/api/ReactionTarget.java
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The denormalised counter
--
-- reactions_counter_shard stays authoritative for a contended target; this column
-- is the cheap read that a conversation history page uses, so rendering 50 messages
-- does not mean 50 summed shard reads.
--
-- ALTER on the partitioned parent propagates to all 16 partitions.
-- ---------------------------------------------------------------------------

ALTER TABLE messaging_message
    ADD COLUMN reaction_count integer NOT NULL DEFAULT 0;

ALTER TABLE messaging_message
    ADD CONSTRAINT messaging_message_reaction_count_non_negative
    CHECK (reaction_count >= 0);

COMMENT ON COLUMN messaging_message.reaction_count IS
    'Denormalised count maintained by MessageReactableTarget.adjustCounter. '
    'reactions_counter_shard remains authoritative; this exists so a history page does not '
    'sum shards per message.';

-- ---------------------------------------------------------------------------
-- 2. Drop the duplicate
--
-- Deliberately not a rename-and-keep. A table kept "just in case" with no writer is
-- the thing this migration exists to remove, and keeping it would reproduce the
-- ambiguity one name to the left.
-- ---------------------------------------------------------------------------

DROP TABLE IF EXISTS messaging_reaction;

-- ---------------------------------------------------------------------------
-- 3. Receipt lookup by conversation and message
--
-- messaging_receipt has PK (message_id, user_id) and an index on
-- (conversation_id, user_id, at DESC). The read the UI actually performs is
-- "for these 50 messages in this conversation, who has read them" — which neither
-- index serves: the PK is per message and the existing index is per user.
--
-- Without this, rendering read state for a page of history degrades to a scan of
-- every receipt in the conversation.
-- ---------------------------------------------------------------------------

CREATE INDEX messaging_receipt_message_state_idx
    ON messaging_receipt (conversation_id, message_id, state);

-- ---------------------------------------------------------------------------
-- 4. Unread counting
--
-- The inbox badge asks "how many messages in this conversation are newer than my
-- last_read_at". That is a range scan per conversation on (conversation_id,
-- created_at), which messaging_message_conversation_idx already serves — but it is
-- partial on `deleted_at IS NULL` and the count must agree with what the history
-- page shows, which is the same predicate. Recorded here so the next person does not
-- add a redundant index: the existing one is correct and sufficient.
--
-- No DDL in this section by design.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 5. Delete-for-self
--
-- Permission.MESSAGING_MESSAGE_DELETE_FOR_SELF is granted to USER, and
-- messaging_message.deleted_scope permits 'SELF'. Those two facts do not compose:
-- deleted_scope is a column on the shared message row, so setting it to 'SELF'
-- hides the message from EVERY participant. There is no way to express "hidden for
-- one person" on a row all of them read.
--
-- The consequence, had this been built as the schema implied, is the worst kind of
-- privacy bug: a user taps "delete for me" and silently removes the message from the
-- other person's history too. It would look like it worked.
--
-- So per-user hiding gets its own table. Partitioned to match messaging_message, on
-- the same key and modulus, so that the join for a history page stays partition-local
-- rather than fanning across all sixteen.
--
-- deleted_scope's 'SELF' value is now unreachable by design. It is left in the CHECK
-- constraint rather than removed: a constraint change on a partitioned table with
-- sixteen children is real downtime risk for no benefit, and MessageEntity.DeletedScope
-- documents that only EVERYONE is ever written.
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_message_hidden (
    conversation_id uuid        NOT NULL,
    message_id      uuid        NOT NULL,
    user_id         uuid        NOT NULL,
    hidden_at       timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT messaging_message_hidden_pkey
        PRIMARY KEY (conversation_id, message_id, user_id)
) PARTITION BY HASH (conversation_id);

COMMENT ON TABLE messaging_message_hidden IS
    'Per-user "delete for me". A row here hides one message from one participant and is invisible to '
    'every other participant. Distinct from messaging_message.deleted_at, which is an unsend and '
    'affects everyone. Partitioned on the same key and modulus as messaging_message so the history '
    'join stays partition-local.';

DO $$
DECLARE
    partition_index integer;
BEGIN
    FOR partition_index IN 0..15 LOOP
        EXECUTE format(
            'CREATE TABLE messaging_message_hidden_p%s PARTITION OF messaging_message_hidden '
            'FOR VALUES WITH (MODULUS 16, REMAINDER %s)',
            partition_index, partition_index
        );
    END LOOP;
END;
$$;

-- The history page's anti-join: "which of this conversation's messages has this user hidden".
CREATE INDEX messaging_message_hidden_user_idx
    ON messaging_message_hidden (conversation_id, user_id);
