-- ============================================================================
-- V1004 - Social graph
--
-- The hottest read path in the product. Every privacy decision asks this schema
-- "does A follow B", "are A and B friends", "has either blocked the other" - so
-- every one of those questions is answered by a covering index-only scan.
--
-- References:
--   docs/database/ERD.md section 3
--   docs/security/PRIVACY_MODEL.md sections 3, 4
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Follows (asymmetric)
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_follow (
    id          uuid        NOT NULL PRIMARY KEY,
    follower_id uuid        NOT NULL,
    followee_id uuid        NOT NULL,
    -- PENDING when the followee has approval_required set. A pending edge grants
    -- no visibility at all.
    state       varchar(16) NOT NULL DEFAULT 'ACTIVE',
    created_at  timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT socialgraph_follow_no_self CHECK (follower_id <> followee_id),
    CONSTRAINT socialgraph_follow_state_valid CHECK (state IN ('ACTIVE', 'PENDING'))
);

COMMENT ON TABLE socialgraph_follow IS
    'Asymmetric follow edges. Cross-module references to identity_user carry no FK by design.';

-- Both directions, deliberately. The privacy gate asks "does A follow B" on every
-- content read, and the profile screen asks "who follows B". Both must be
-- index-only scans with no heap access, or the gate becomes the bottleneck.
CREATE UNIQUE INDEX socialgraph_follow_pair_idx
    ON socialgraph_follow (follower_id, followee_id);
CREATE INDEX socialgraph_follow_reverse_idx
    ON socialgraph_follow (followee_id, follower_id);

-- Ordered list reads for the "following" and "followers" screens.
CREATE INDEX socialgraph_follow_following_list_idx
    ON socialgraph_follow (follower_id, created_at DESC) WHERE state = 'ACTIVE';
CREATE INDEX socialgraph_follow_followers_list_idx
    ON socialgraph_follow (followee_id, created_at DESC) WHERE state = 'ACTIVE';

-- The approval inbox.
CREATE INDEX socialgraph_follow_pending_idx
    ON socialgraph_follow (followee_id, created_at DESC) WHERE state = 'PENDING';

-- ---------------------------------------------------------------------------
-- Friend requests
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_friend_request (
    id           uuid        NOT NULL PRIMARY KEY,
    requester_id uuid        NOT NULL,
    addressee_id uuid        NOT NULL,
    state        varchar(16) NOT NULL DEFAULT 'PENDING',
    message      varchar(300)    NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    decided_at   timestamptz     NULL,

    CONSTRAINT socialgraph_friend_request_no_self CHECK (requester_id <> addressee_id),
    CONSTRAINT socialgraph_friend_request_state_valid
        CHECK (state IN ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED'))
);

-- Only one request may be outstanding per ordered pair. Terminal rows are kept so
-- that a decline can suppress re-requests for 30 days without telling the
-- requester a decline happened.
CREATE UNIQUE INDEX socialgraph_friend_request_pending_unique
    ON socialgraph_friend_request (requester_id, addressee_id) WHERE state = 'PENDING';

CREATE INDEX socialgraph_friend_request_incoming_idx
    ON socialgraph_friend_request (addressee_id, created_at DESC) WHERE state = 'PENDING';
CREATE INDEX socialgraph_friend_request_outgoing_idx
    ON socialgraph_friend_request (requester_id, created_at DESC) WHERE state = 'PENDING';
-- Supports the "was this declined recently" check without revealing it to the caller.
CREATE INDEX socialgraph_friend_request_recent_declines_idx
    ON socialgraph_friend_request (requester_id, addressee_id, decided_at DESC)
    WHERE state = 'DECLINED';

-- ---------------------------------------------------------------------------
-- Friendships (symmetric, stored once)
--
-- CHECK (user_a_id < user_b_id) enforces a canonical ordering, so a friendship is
-- exactly one row. Two rows per friendship would double the table and introduce a
-- whole bug class - "the reverse row is missing" - that simply cannot occur here.
-- Callers canonicalise the pair with nexora_pair_low/high before querying.
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_friendship (
    id         uuid        NOT NULL PRIMARY KEY,
    user_a_id  uuid        NOT NULL,
    user_b_id  uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Which side sent the accepted request. Occasionally useful in a harassment
    -- case ("who initiated contact").
    initiated_by uuid          NULL,

    CONSTRAINT socialgraph_friendship_canonical CHECK (user_a_id < user_b_id)
);

COMMENT ON TABLE socialgraph_friendship IS
    'Symmetric friendship stored once under a canonical ordering (user_a_id < user_b_id).';

CREATE UNIQUE INDEX socialgraph_friendship_pair_idx
    ON socialgraph_friendship (user_a_id, user_b_id);
CREATE INDEX socialgraph_friendship_reverse_idx
    ON socialgraph_friendship (user_b_id, user_a_id);
-- Friends-list reads, from either side.
CREATE INDEX socialgraph_friendship_a_recent_idx
    ON socialgraph_friendship (user_a_id, created_at DESC);
CREATE INDEX socialgraph_friendship_b_recent_idx
    ON socialgraph_friendship (user_b_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Close friends (asymmetric by design)
--
-- A listing B does not imply B lists A. That asymmetry is the point: the
-- CLOSE_FRIENDS audience means "the people I chose", not "a mutual tier".
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_close_friend (
    owner_id   uuid        NOT NULL,
    target_id  uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT socialgraph_close_friend_pkey PRIMARY KEY (owner_id, target_id),
    CONSTRAINT socialgraph_close_friend_no_self CHECK (owner_id <> target_id)
);

COMMENT ON TABLE socialgraph_close_friend IS
    'Asymmetric. Powers the CLOSE_FRIENDS audience value.';

CREATE INDEX socialgraph_close_friend_target_idx ON socialgraph_close_friend (target_id);

-- ---------------------------------------------------------------------------
-- Blocks
--
-- Stored one-directional, ALWAYS evaluated bidirectionally. The reverse index is
-- what makes the bidirectional check a single cheap lookup rather than two.
--
-- This table is read on essentially every cross-user operation in the product, so
-- it is deliberately narrow: five columns, both directions covered, nothing that
-- would push it out of cache.
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_block (
    id         uuid        NOT NULL PRIMARY KEY,
    blocker_id uuid        NOT NULL,
    blocked_id uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT socialgraph_block_no_self CHECK (blocker_id <> blocked_id)
);

COMMENT ON TABLE socialgraph_block IS
    'Blocks. Evaluated bidirectionally and BEFORE every other visibility rule '
    '(PRIVACY_MODEL.md section 3.3). Nexora has no one-way block: a one-way block leaves the blocker '
    'visible to the person they are trying to get away from.';

CREATE UNIQUE INDEX socialgraph_block_pair_idx ON socialgraph_block (blocker_id, blocked_id);
CREATE INDEX socialgraph_block_reverse_idx ON socialgraph_block (blocked_id, blocker_id);
CREATE INDEX socialgraph_block_blocker_recent_idx
    ON socialgraph_block (blocker_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Mutes
--
-- Shapes distribution only. A muted account's content is still reachable by
-- direct navigation, which is the difference between mute and block.
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_mute (
    id         uuid        NOT NULL PRIMARY KEY,
    muter_id   uuid        NOT NULL,
    muted_id   uuid            NULL,
    -- Either a user or a keyword, never both.
    keyword    varchar(80)     NULL,
    scope      varchar(16) NOT NULL DEFAULT 'ALL',
    expires_at timestamptz     NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT socialgraph_mute_target
        CHECK ((muted_id IS NOT NULL) <> (keyword IS NOT NULL)),
    CONSTRAINT socialgraph_mute_no_self CHECK (muted_id IS NULL OR muter_id <> muted_id),
    CONSTRAINT socialgraph_mute_scope_valid CHECK (scope IN ('ALL', 'FEED', 'NOTIFICATIONS'))
);

CREATE UNIQUE INDEX socialgraph_mute_user_unique
    ON socialgraph_mute (muter_id, muted_id) WHERE muted_id IS NOT NULL;
CREATE UNIQUE INDEX socialgraph_mute_keyword_unique
    ON socialgraph_mute (muter_id, keyword) WHERE keyword IS NOT NULL;
CREATE INDEX socialgraph_mute_muter_idx ON socialgraph_mute (muter_id);
CREATE INDEX socialgraph_mute_expiry_idx ON socialgraph_mute (expires_at)
    WHERE expires_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Restrict
--
-- The quiet control. A restricted account's comments on your content are held for
-- your approval and visible only to them; their DMs go to requests; they see no
-- read receipts from you. They are never told - which is the whole purpose, for
-- situations where a block would escalate.
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_restrict (
    owner_id   uuid        NOT NULL,
    target_id  uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT socialgraph_restrict_pkey PRIMARY KEY (owner_id, target_id),
    CONSTRAINT socialgraph_restrict_no_self CHECK (owner_id <> target_id)
);

CREATE INDEX socialgraph_restrict_target_idx ON socialgraph_restrict (target_id);

-- ---------------------------------------------------------------------------
-- Limit interactions
--
-- A 7-day victim-protective mode reachable from any report screen: only followers
-- older than 7 days may comment, mention or DM. Offered immediately when
-- brigading is detected, before any review happens.
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_interaction_limit (
    user_id    uuid        NOT NULL PRIMARY KEY,
    enabled_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    reason     varchar(48)     NULL
);

CREATE INDEX socialgraph_interaction_limit_expiry_idx
    ON socialgraph_interaction_limit (expires_at);

-- ---------------------------------------------------------------------------
-- Counters
--
-- Denormalised, maintained by event consumers, never COUNT(*) on a read path.
-- Reconciled nightly by CounterReconciliationWorker, which REPORTS drift rather
-- than silently fixing it: drift means a consumer bug worth finding.
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_counter (
    user_id          uuid        NOT NULL PRIMARY KEY,
    follower_count   integer     NOT NULL DEFAULT 0,
    following_count  integer     NOT NULL DEFAULT 0,
    friend_count     integer     NOT NULL DEFAULT 0,
    post_count       integer     NOT NULL DEFAULT 0,
    updated_at       timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT socialgraph_counter_non_negative CHECK (
        follower_count >= 0 AND following_count >= 0
        AND friend_count >= 0 AND post_count >= 0
    )
);

COMMENT ON TABLE socialgraph_counter IS
    'Denormalised counters. Reconciled nightly; drift is reported, not silently corrected.';

-- Supports the feed fan-out decision: an author above the threshold is served by
-- pull rather than by write fan-out (adr/0005).
CREATE INDEX socialgraph_counter_follower_count_idx
    ON socialgraph_counter (follower_count DESC);

CREATE TABLE socialgraph_counter_drift (
    id            uuid        NOT NULL PRIMARY KEY,
    user_id       uuid        NOT NULL,
    counter_name  varchar(32) NOT NULL,
    stored_value  integer     NOT NULL,
    actual_value  integer     NOT NULL,
    detected_at   timestamptz NOT NULL DEFAULT now(),
    corrected_at  timestamptz     NULL
);

COMMENT ON TABLE socialgraph_counter_drift IS
    'Reconciliation findings. A row here means an event consumer missed or double-counted something.';

CREATE INDEX socialgraph_counter_drift_uncorrected_idx
    ON socialgraph_counter_drift (detected_at) WHERE corrected_at IS NULL;

-- ---------------------------------------------------------------------------
-- Follow churn tracking
--
-- Follow-then-unfollow of the same target more than twice in 7 days is rejected.
-- The behaviour is pure spam: it exists to trigger a follow-back notification and
-- then quietly reclaim the follow slot (THREAT_MODEL.md T-18).
-- ---------------------------------------------------------------------------

CREATE TABLE socialgraph_follow_churn (
    follower_id uuid        NOT NULL,
    followee_id uuid        NOT NULL,
    cycle_count smallint    NOT NULL DEFAULT 1,
    first_at    timestamptz NOT NULL DEFAULT now(),
    last_at     timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT socialgraph_follow_churn_pkey PRIMARY KEY (follower_id, followee_id)
);

CREATE INDEX socialgraph_follow_churn_last_idx ON socialgraph_follow_churn (last_at);
