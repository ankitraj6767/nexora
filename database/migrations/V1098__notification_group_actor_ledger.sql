-- Exact distinct contributors for new notification groups. Legacy sample arrays cannot reconstruct history.
ALTER TABLE notifications_group
    ADD COLUMN actor_ledger_complete boolean NOT NULL DEFAULT false;

CREATE TABLE notifications_group_actor (
    group_id uuid NOT NULL REFERENCES notifications_group(id) ON DELETE CASCADE,
    actor_id uuid NOT NULL,
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (group_id, actor_id)
);

CREATE INDEX notifications_group_actor_by_actor_idx
    ON notifications_group_actor (actor_id, group_id);
CREATE INDEX notifications_group_actor_recent_idx
    ON notifications_group_actor (group_id, occurred_at DESC, actor_id DESC);
CREATE INDEX notifications_group_first_at_idx
    ON notifications_group (first_at, id);
-- Remove a known erased account from the retained legacy sample without guessing missing contributors.
CREATE INDEX notifications_group_legacy_sample_idx
    ON notifications_group USING gin (recent_actor_ids);
