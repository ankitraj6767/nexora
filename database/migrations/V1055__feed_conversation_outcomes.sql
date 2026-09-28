-- =============================================================================
-- V1055 — Reply outcomes for the ranker's conversationProbability term.
-- =============================================================================
-- The term was a literal zero because nothing recorded whether an impression was
-- followed by a conversation. This records exactly that, and keeps only counts.
--
-- Two pieces:
--
--   feed_seen_marker.conversed / .outcome_resolved
--       Per (viewer, post) impression, inside the table that already holds it and
--       already expires after seven days (FeedMaintenanceWorker). `conversed` is
--       set by FeedConversationOutcomeHandler when comments.CommentCreated shows
--       the viewer commented or replied on the post within 24 hours of first
--       being shown it. `outcome_resolved` is set once the 24-hour window (plus a
--       grace for outbox lag) has closed and the impression has been folded into
--       the aggregate below. No new per-viewer history is created: both flags die
--       with the marker, which is the existing seven-day retention.
--
--   feed_conversation_outcome_daily
--       Counts per UTC day of impression x relationship bucket x feed source:
--       impressions shown, impressions followed by a reply. No user id, no post
--       id, no author id. This is the only thing that outlives the marker, and it
--       is what FeedConversationModel smooths into a probability. Pruned after
--       90 days by FeedConversationOutcomeWorker; the model reads 28.
--
-- relationship is the viewer->author bucket at resolution time (CLOSE_FRIEND,
-- FRIEND, MUTUAL, FOLLOW, FOF, NONE, MUTED); source is the timeline row's source
-- (FOLLOW, FRIEND, COMMUNITY, REPOST, RECOMMENDED, PAGE). Self-impressions are
-- never counted.
--
-- Grants: the default privileges from V1050 give nexora_app DML on the new table.
-- It is not append-only (rows are upserted), so nexora_append_only_policy is
-- unchanged. Adding columns with constant defaults is a catalogue-only change.
-- =============================================================================

ALTER TABLE feed_seen_marker
    ADD COLUMN conversed        boolean NOT NULL DEFAULT false,
    ADD COLUMN outcome_resolved boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN feed_seen_marker.conversed IS
    'The viewer commented or replied on the post within 24h of seen_at (comments.CommentCreated). V1055.';
COMMENT ON COLUMN feed_seen_marker.outcome_resolved IS
    'Folded into feed_conversation_outcome_daily; the outcome window is closed. V1055.';

-- The resolver's selection: unresolved markers whose window has closed, oldest first.
CREATE INDEX feed_seen_marker_unresolved_idx
    ON feed_seen_marker (seen_at)
    WHERE NOT outcome_resolved;

CREATE TABLE feed_conversation_outcome_daily (
    day          date        NOT NULL,
    relationship varchar(16) NOT NULL,
    source       varchar(16) NOT NULL,
    impressions  bigint      NOT NULL DEFAULT 0,
    replies      bigint      NOT NULL DEFAULT 0,
    updated_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT feed_conversation_outcome_daily_pkey PRIMARY KEY (day, relationship, source),
    CONSTRAINT feed_conversation_outcome_daily_counts CHECK (impressions >= 0 AND replies >= 0
                                                             AND replies <= impressions)
);

COMMENT ON TABLE feed_conversation_outcome_daily IS
    'Aggregate reply outcomes per impression day x relationship bucket x feed source, for the ranker''s '
    'conversationProbability term. Counts only: no viewer, author or post id. V1055.';
