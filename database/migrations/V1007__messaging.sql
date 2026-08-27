-- ============================================================================
-- V1007 - Messaging
--
-- IMPORTANT, and stated here because this is the table an engineer will read:
-- Nexora does NOT implement end-to-end encryption. Message bodies are encrypted
-- in transit and at rest at the storage layer, and are readable by anyone with
-- database access. See docs/security/PRIVACY_MODEL.md#messaging. No code comment,
-- column name, or product string may imply otherwise.
--
-- References:
--   docs/database/ERD.md section 7
--   docs/moderation/MODERATION_SYSTEM.md section 11.2 (the nine-condition DM access path)
--   docs/security/THREAT_MODEL.md T-07, T-17
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Conversations
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_conversation (
    id                      uuid         NOT NULL PRIMARY KEY,
    type                    varchar(16)  NOT NULL,
    title                   varchar(120)     NULL,
    avatar_media_id         uuid             NULL,
    created_by              uuid         NOT NULL,

    -- Canonical 'min(uuid):max(uuid)' for a DIRECT conversation. The UNIQUE index on
    -- it is what makes "open a chat with this person" idempotent - without it, two
    -- simultaneous taps create two conversations and the user loses half their
    -- history to a thread they never open again.
    direct_key              varchar(80)      NULL,

    last_message_at         timestamptz      NULL,
    last_message_id         uuid             NULL,
    message_count           integer      NOT NULL DEFAULT 0,

    created_at              timestamptz  NOT NULL DEFAULT now(),
    updated_at              timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT messaging_conversation_type_valid CHECK (type IN ('DIRECT', 'GROUP')),
    CONSTRAINT messaging_conversation_direct_key_pair
        CHECK ((type = 'DIRECT') = (direct_key IS NOT NULL)),
    CONSTRAINT messaging_conversation_group_needs_title
        CHECK (type <> 'GROUP' OR title IS NOT NULL)
);

COMMENT ON COLUMN messaging_conversation.direct_key IS
    'Canonical participant pair for DIRECT conversations. Makes conversation creation idempotent.';

CREATE UNIQUE INDEX messaging_conversation_direct_key_unique
    ON messaging_conversation (direct_key) WHERE direct_key IS NOT NULL;
CREATE INDEX messaging_conversation_recent_idx
    ON messaging_conversation (last_message_at DESC NULLS LAST);

CREATE TRIGGER messaging_conversation_touch
    BEFORE UPDATE ON messaging_conversation
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Participants
--
-- Membership here is the ONLY thing that grants access to a conversation
-- (IsConversationMember). There is no admin override and no staff role that can
-- read a conversation by virtue of the role - see moderation access below.
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_participant (
    conversation_id      uuid        NOT NULL
                                     REFERENCES messaging_conversation(id) ON DELETE CASCADE,
    user_id              uuid        NOT NULL,
    role                 varchar(16) NOT NULL DEFAULT 'MEMBER',
    joined_at            timestamptz NOT NULL DEFAULT now(),
    -- Set rather than deleting the row, so history stays attributable and so a
    -- member who left cannot silently rejoin an evidence window.
    left_at              timestamptz     NULL,
    last_read_message_id uuid            NULL,
    last_read_at         timestamptz     NULL,
    muted_until          timestamptz     NULL,
    notification_level   varchar(16) NOT NULL DEFAULT 'ALL',

    CONSTRAINT messaging_participant_pkey PRIMARY KEY (conversation_id, user_id),
    CONSTRAINT messaging_participant_role_valid CHECK (role IN ('MEMBER', 'ADMIN')),
    CONSTRAINT messaging_participant_notification_level_valid
        CHECK (notification_level IN ('ALL', 'MENTIONS', 'NONE'))
);

-- The inbox query.
CREATE INDEX messaging_participant_user_idx
    ON messaging_participant (user_id, conversation_id) WHERE left_at IS NULL;

-- ---------------------------------------------------------------------------
-- Messages
--
-- Partitioned by HASH (conversation_id), 16 partitions, FROM DAY ONE. This is the
-- one table where we accept the up-front cost of partitioning before there is any
-- volume, because retro-partitioning the highest-write table in the system is far
-- more painful than starting partitioned. A partitioned table's primary key must
-- include the partition key, hence PRIMARY KEY (id, conversation_id).
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_message (
    id                       uuid          NOT NULL,
    conversation_id          uuid          NOT NULL,
    sender_id                uuid          NOT NULL,
    kind                     varchar(16)   NOT NULL DEFAULT 'TEXT',
    -- Plain text. Not end-to-end encrypted (see the file header).
    body                     varchar(4000)     NULL,
    reply_to_message_id      uuid              NULL,
    forwarded_from_message_id uuid             NULL,
    media_asset_id           uuid              NULL,
    -- Echoed back on the realtime MSG frame so the client reconciles its optimistic
    -- bubble with the server-assigned id instead of showing a duplicate.
    client_id                varchar(64)       NULL,
    simhash                  bigint            NULL,
    created_at               timestamptz   NOT NULL DEFAULT now(),
    edited_at                timestamptz       NULL,
    deleted_at               timestamptz       NULL,
    deleted_scope            varchar(16)       NULL,

    CONSTRAINT messaging_message_pkey PRIMARY KEY (id, conversation_id),
    CONSTRAINT messaging_message_kind_valid CHECK (kind IN (
        'TEXT', 'IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT', 'GIF', 'STICKER',
        'SYSTEM', 'STORY_REPLY'
    )),
    CONSTRAINT messaging_message_deleted_scope_valid
        CHECK (deleted_scope IS NULL OR deleted_scope IN ('SELF', 'EVERYONE')),
    CONSTRAINT messaging_message_has_content CHECK (
        body IS NOT NULL OR media_asset_id IS NOT NULL OR kind = 'SYSTEM'
    )
) PARTITION BY HASH (conversation_id);

COMMENT ON TABLE messaging_message IS
    'Message bodies in plain text. NOT end-to-end encrypted - see PRIVACY_MODEL.md#messaging. '
    'Partitioned by conversation_id from day one.';
COMMENT ON COLUMN messaging_message.client_id IS
    'Client-generated correlation id, echoed on the realtime frame so an optimistic bubble reconciles '
    'rather than duplicating.';

CREATE INDEX messaging_message_conversation_idx
    ON messaging_message (conversation_id, created_at DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX messaging_message_sender_idx ON messaging_message (sender_id, created_at DESC);
-- Cross-recipient duplicate detection for DM spam (T-17).
CREATE INDEX messaging_message_simhash_idx ON messaging_message (simhash, created_at DESC)
    WHERE simhash IS NOT NULL;

DO $$
DECLARE
    partition_index integer;
BEGIN
    FOR partition_index IN 0..15 LOOP
        EXECUTE format(
            'CREATE TABLE messaging_message_p%s PARTITION OF messaging_message '
            'FOR VALUES WITH (MODULUS 16, REMAINDER %s)',
            partition_index, partition_index
        );
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Receipts
--
-- Reciprocal by design: turning your read receipts off also hides other people's
-- from you. In a group the receipt shows only when both the reader and the viewer
-- have receipts enabled. Enforced in ReadReceiptService, recorded here.
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_receipt (
    message_id      uuid        NOT NULL,
    conversation_id uuid        NOT NULL,
    user_id         uuid        NOT NULL,
    state           varchar(16) NOT NULL,
    at              timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT messaging_receipt_pkey PRIMARY KEY (message_id, user_id),
    CONSTRAINT messaging_receipt_state_valid CHECK (state IN ('DELIVERED', 'READ'))
);

CREATE INDEX messaging_receipt_conversation_idx
    ON messaging_receipt (conversation_id, user_id, at DESC);

-- ---------------------------------------------------------------------------
-- Message requests
--
-- The single most effective DM-spam control available without a classifier. A
-- message from a non-friend lands here: no push, no badge, preview hidden until
-- accepted. Declining silently blocks further requests from that sender - the
-- sender is not told, because telling them turns a decline into a signal to retry
-- from a new account.
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_request (
    id              uuid        NOT NULL PRIMARY KEY,
    conversation_id uuid        NOT NULL
                                REFERENCES messaging_conversation(id) ON DELETE CASCADE,
    requester_id    uuid        NOT NULL,
    recipient_id    uuid        NOT NULL,
    state           varchar(16) NOT NULL DEFAULT 'PENDING',
    created_at      timestamptz NOT NULL DEFAULT now(),
    decided_at      timestamptz     NULL,

    CONSTRAINT messaging_request_unique UNIQUE (conversation_id, recipient_id),
    CONSTRAINT messaging_request_state_valid
        CHECK (state IN ('PENDING', 'ACCEPTED', 'DECLINED')),
    CONSTRAINT messaging_request_no_self CHECK (requester_id <> recipient_id)
);

COMMENT ON TABLE messaging_request IS
    'Non-friend first contact. No notification until accepted. Declining is silent by design.';

CREATE INDEX messaging_request_recipient_idx
    ON messaging_request (recipient_id, created_at DESC) WHERE state = 'PENDING';
CREATE INDEX messaging_request_requester_idx
    ON messaging_request (requester_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Message reactions
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_reaction (
    message_id      uuid        NOT NULL,
    conversation_id uuid        NOT NULL,
    actor_id        uuid        NOT NULL,
    reaction_type   varchar(24) NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT messaging_reaction_pkey PRIMARY KEY (message_id, actor_id)
);

CREATE INDEX messaging_reaction_conversation_idx ON messaging_reaction (conversation_id);

-- ---------------------------------------------------------------------------
-- Conversation reports
--
-- The ONLY path by which message content can ever become visible to staff.
--
-- The window is computed at report time and FIXED on the case. A reviewer cannot
-- widen it; widening requires TRUST_SAFETY_ADMIN approval, creates a new evidence
-- record, and is reported in the monthly access review. Requesting a message id
-- outside the window is not a 403 - it is a security event that pages the on-call,
-- because the only way to construct such a request is to try.
--
-- Messages sent AFTER the report are never included. A conversation report is not
-- a wiretap.
-- ---------------------------------------------------------------------------

CREATE TABLE messaging_conversation_report (
    id                uuid        NOT NULL PRIMARY KEY,
    conversation_id   uuid        NOT NULL
                                  REFERENCES messaging_conversation(id) ON DELETE CASCADE,
    reporter_id       uuid        NOT NULL,
    reported_user_id  uuid            NULL,
    anchor_message_id uuid        NOT NULL,
    reason            varchar(48) NOT NULL,
    detail            varchar(2000)   NULL,
    -- min(anchor - 24h, first message) .. min(anchor + 1h, report time), capped at
    -- 50 messages centred on the anchor.
    evidence_from     timestamptz NOT NULL,
    evidence_to       timestamptz NOT NULL,
    message_cap       smallint    NOT NULL DEFAULT 50,
    case_id           uuid            NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT messaging_conversation_report_window
        CHECK (evidence_to > evidence_from)
);

COMMENT ON TABLE messaging_conversation_report IS
    'The only path to staff visibility of message content. The evidence window is fixed here at '
    'report time and cannot be widened by a reviewer. See MODERATION_SYSTEM.md section 11.2.';

CREATE INDEX messaging_conversation_report_conversation_idx
    ON messaging_conversation_report (conversation_id);
CREATE INDEX messaging_conversation_report_case_idx
    ON messaging_conversation_report (case_id) WHERE case_id IS NOT NULL;
CREATE INDEX messaging_conversation_report_reporter_idx
    ON messaging_conversation_report (reporter_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Typing and presence are NOT tables
--
-- Both are ephemeral and live in Redis with a short TTL (adr/0003 documents them as
-- the two places where Redis is authoritative). Persisting a row per keystroke or
-- per heartbeat would be an enormous write volume for data that is worthless one
-- second later, and losing it costs nothing beyond everyone appearing offline for
-- 45 seconds.
-- ---------------------------------------------------------------------------
