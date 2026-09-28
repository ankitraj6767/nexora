-- ============================================================================
-- V1051 - Versioned analytics salt
--
-- analytics_event.actor_key is HMAC-SHA256(user_id, salt). The analytics schema
-- has no user_id, so the salt is the only link between an event and an account,
-- and rotating it used to split every person into two actors (inflating DAU/WAU/
-- MAU and every cohort spanning the rotation) and orphan older rows from erasure
-- (TODO.md, "nexora.secrets.analytics-salt has the same problem").
--
-- This migration makes the salt versioned:
--
--   1. analytics_event.salt_version - which salt keyed actor_key. Every existing
--      row was written with the single legacy salt, which is version 1. A
--      constant default is a catalogue-only change on PostgreSQL 11+, including
--      on a partitioned parent, so this does not rewrite the table.
--
--   2. analytics_actor_key_link - old key -> new key, written by ActorKeyLinker
--      the first time an account is seen under the active version while an older
--      version is still configured. Both columns are one-way HMACs of the same
--      account under different salts: the table holds no user id and cannot be
--      turned into one without a salt. Rollups map an old-version key forward
--      through it, so one person is one actor across the transition window.
--
-- The link table is NOT append-only. Its rows are removed when an account is
-- erased (AnalyticsAccountErasure) and in bulk when a transition window closes
-- (RUNBOOKS.md RB-32), so it is deliberately absent from nexora_append_only_policy.
-- ============================================================================

ALTER TABLE analytics_event
    ADD COLUMN IF NOT EXISTS salt_version smallint NOT NULL DEFAULT 1;

COMMENT ON COLUMN analytics_event.salt_version IS
    'Which nexora.secrets.analytics-salts version keyed actor_key. 1 = the legacy single '
    'nexora.secrets.analytics-salt. Null actor_key (anonymous event) still carries the version it '
    'would have been keyed under; it is never read for those rows.';

CREATE TABLE IF NOT EXISTS analytics_actor_key_link (
    old_version  smallint    NOT NULL,
    old_key      bytea       NOT NULL,
    new_version  smallint    NOT NULL,
    new_key      bytea       NOT NULL,
    linked_at    timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT analytics_actor_key_link_pkey PRIMARY KEY (old_version, old_key, new_version),
    CONSTRAINT analytics_actor_key_link_versions_differ CHECK (old_version <> new_version),
    -- HMAC-SHA256 output. A key of any other length is a bug in the writer.
    CONSTRAINT analytics_actor_key_link_key_lengths CHECK (
        octet_length(old_key) = 32 AND octet_length(new_key) = 32)
);

-- Erasure starts from the key derived under the active salt and needs every
-- older key that points at it.
CREATE INDEX IF NOT EXISTS analytics_actor_key_link_new_idx
    ON analytics_actor_key_link (new_version, new_key);

COMMENT ON TABLE analytics_actor_key_link IS
    'Salt-rotation linkage: actor_key under an older analytics salt -> actor_key under the active one. '
    'Both are one-way HMACs; no user id. Written once per account during a transition window, read by '
    'the rollups to avoid double-counting, dropped per old_version when the window closes (RB-32). '
    'Not append-only: erasure deletes an account''s rows.';
