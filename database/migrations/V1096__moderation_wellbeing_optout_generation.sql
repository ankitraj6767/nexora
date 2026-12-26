-- Each current preference has an immutable receipt. A stale removal may never
-- clear a later opt-out of the same category, even if its timestamp is identical.
-- Existing expiry and creation timestamps are left unchanged.
ALTER TABLE moderation_wellbeing_optout
    ADD COLUMN preference_id uuid NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX moderation_wellbeing_optout_preference_idx
    ON moderation_wellbeing_optout (preference_id);
