-- ============================================================================
-- V1032: messaging — multiple attachments per message, and full-text search
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Attachments
--
-- Up to ten photos/videos/GIFs, or one voice note, or one document, per message, in the sender's order.
--
-- messaging_message.media_asset_id stays and is still written, with the first attachment:
--   * clients that have not upgraded read MessageView.media, which is built from it;
--   * messaging_message_has_content (V1017) is satisfied by it for a message with no body.
-- Rows written before this migration have no attachment rows and are read through that column alone.
--
-- Partitioned by conversation_id like messaging_message and messaging_message_hidden (V1015), so the
-- per-page lookup stays inside one partition. No foreign key to messaging_message: a partitioned parent's key
-- is (id, conversation_id), and no table in this schema references it — ordering and existence are maintained
-- by MessageService writing both in one transaction, and a dangling row renders as nothing.
--
-- No foreign key to media_asset either: another module's table (MODULE_BOUNDARIES.md rule 4). One asset can be
-- referenced by several messages, because a forward points at the original's assets rather than copying bytes.
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_message_attachment (
    conversation_id uuid        NOT NULL,
    message_id      uuid        NOT NULL,
    position        smallint    NOT NULL,
    media_asset_id  uuid        NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT messaging_message_attachment_pkey PRIMARY KEY (conversation_id, message_id, position),
    CONSTRAINT messaging_message_attachment_position_range CHECK (position >= 0 AND position < 10)
) PARTITION BY HASH (conversation_id);

COMMENT ON TABLE messaging_message_attachment IS
    'A message''s attachments in order. messaging_message.media_asset_id still holds the first, for old clients.';

DO $$
DECLARE
    partition_index integer;
BEGIN
    FOR partition_index IN 0..15 LOOP
        EXECUTE format(
            'CREATE TABLE messaging_message_attachment_p%s PARTITION OF messaging_message_attachment '
            'FOR VALUES WITH (MODULUS 16, REMAINDER %s)',
            partition_index, partition_index
        );
    END LOOP;
END;
$$;

-- Unsending an original must not release an asset a forward still shows: "who else references this asset".
CREATE INDEX messaging_message_attachment_asset_idx ON messaging_message_attachment (media_asset_id);

-- ---------------------------------------------------------------------------
-- Search
--
-- 'simple' rather than a language configuration: the first market writes Hindi, English and Hinglish in the
-- same message, and a stemmer for one language mangles the others. 'simple' lower-cases and splits on
-- non-word characters, which is correct for all three. Generated, so an unsend — which nulls body — empties
-- the vector in the same statement, and no index maintenance can fall behind the text.
--
-- Queries shorter than three characters use ILIKE instead (MessageSearchStore); a tsquery of one or two
-- characters matches whole lexemes only, which is not what somebody typing "hi" expects.
-- ---------------------------------------------------------------------------

ALTER TABLE messaging_message
    ADD COLUMN search_vector tsvector
        GENERATED ALWAYS AS (to_tsvector('simple', coalesce(body, ''))) STORED;

CREATE INDEX messaging_message_search_idx ON messaging_message USING gin (search_vector);
