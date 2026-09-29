-- =============================================================================
-- V1074 — Profile links and birthday visibility (brief §7, §8).
-- =============================================================================
-- Links. profiles_link has existed since V1003 and nothing wrote to it: the
-- profile carried one website_url. From here PATCH /users/me/profile takes up
-- to five links (URL + optional label) and profiles_link is the list. The
-- first link's URL is mirrored into profiles_profile.website_url, which
-- ProfileView.websiteUrl has always carried, so a client that predates links
-- keeps showing — and editing — the first one.
--
--   * label becomes optional (a link with no label shows its address);
--   * sort_order is 0..4 and unique per account, so the list has one order.
--     Replacement is delete-then-insert in one transaction
--     (ProfileLinkRepository.deleteAllOfUser runs before the inserts);
--   * the URL rule is application-side (platform.text.PublicWebUrls, shared
--     with a page's website). V1003's scheme CHECK stays as the floor.
--
-- Backfill: every existing website_url that passes that scheme CHECK becomes
-- the account's first link, so the list and the mirror agree from the start.
-- A legacy value without a scheme stays in website_url only and is replaced
-- the first time its owner edits their links.
--
-- Birthday. show_birth_year on profiles_profile: whether a visible birthday
-- includes the year. Who may see the birthday at all is a privacy setting,
-- privacy.profile.birthday_visibility (default NO_ONE; for a minor always
-- NO_ONE), resolved from PrivacySetting like every other key — no row in
-- privacy_settings changes here. The date itself stays write-once on
-- identity_user.birth_date and is read through identity.api.BirthDates only
-- when that setting admits the viewer.
--
-- Covered by ProfileAccountExport (profiles_profile, profiles_link) and
-- ProfileAccountErasure, which already listed profiles_link. No new table:
-- V1050's grants to nexora_app already cover both.
-- =============================================================================

ALTER TABLE profiles_link
    ALTER COLUMN label DROP NOT NULL;

ALTER TABLE profiles_link
    ADD CONSTRAINT profiles_link_label_not_blank CHECK (label IS NULL OR btrim(label) <> ''),
    ADD CONSTRAINT profiles_link_sort_order_range CHECK (sort_order BETWEEN 0 AND 4);

CREATE UNIQUE INDEX IF NOT EXISTS profiles_link_user_sort_uidx ON profiles_link (user_id, sort_order);

INSERT INTO profiles_link (id, user_id, label, url, sort_order, created_at)
SELECT gen_random_uuid(), p.user_id, NULL, btrim(p.website_url), 0, now()
  FROM profiles_profile p
 WHERE p.website_url IS NOT NULL
   AND btrim(p.website_url) ~* '^https?://'
   AND NOT EXISTS (SELECT 1 FROM profiles_link l WHERE l.user_id = p.user_id);

ALTER TABLE profiles_profile
    ADD COLUMN IF NOT EXISTS show_birth_year boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN profiles_profile.show_birth_year IS
    'Whether the birthday, when privacy.profile.birthday_visibility shows it to a viewer, includes the year. '
    'Never consulted for a minor, whose birthday is not shown to anybody else. V1074.';
COMMENT ON COLUMN profiles_profile.website_url IS
    'Mirrors the first profiles_link URL since V1074, for clients that predate links.';
COMMENT ON COLUMN profiles_link.label IS
    'Optional since V1074; NULL shows the address. At most 40 characters (ProfileLinkRules).';
