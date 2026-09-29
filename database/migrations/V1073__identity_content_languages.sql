-- =============================================================================
-- V1073 — Reading languages on the account (brief §7, §56).
-- =============================================================================
-- /users/me/preferences stored the interface locale, timezone, country and
-- region, and nothing about which languages a person wants to READ posts in —
-- the "content languages" of the screen inventory (SET-09), which the web and
-- mobile onboarding language steps had to leave out for want of a field.
--
--   content_languages        ISO-639-1 codes, most preferred first, joined with
--                            commas ('hi,en'). NULL for no preference. At most
--                            ten: 10 × 2 letters + 9 commas = 29 characters. The
--                            closed list of codes is application-side
--                            (identity.api.ContentLanguages.SUPPORTED); the CHECK
--                            pins only the shape, so widening the list needs no
--                            migration. A delimited string rather than text[]:
--                            it is read whole and written whole, never queried
--                            by element.
--   translate_automatically  the person's choice, stored for clients. Nothing on
--                            the server translates yet.
--
-- Read by feed's Discover ranking as a soft preference (DiscoverRanker v2): a
-- post whose language is one of these ranks higher; nothing is excluded for
-- being in another language.
--
-- Both columns are the person's own data: exported by IdentityAccountExport
-- (identity_user allow-list) and gone with the row when the account is sealed
-- (AccountTombstoneWriter). Adding a nullable column and a NOT NULL column with
-- a constant default are catalogue-only changes. No new table: V1050's grants
-- to nexora_app already cover identity_user.
-- =============================================================================

ALTER TABLE identity_user
    ADD COLUMN IF NOT EXISTS content_languages varchar(29) NULL,
    ADD COLUMN IF NOT EXISTS translate_automatically boolean NOT NULL DEFAULT false;

ALTER TABLE identity_user
    ADD CONSTRAINT identity_user_content_languages_shape
        CHECK (content_languages IS NULL OR content_languages ~ '^[a-z]{2}(,[a-z]{2}){0,9}$');

COMMENT ON COLUMN identity_user.content_languages IS
    'Languages the person reads posts in, most preferred first: comma-separated ISO-639-1 codes from '
    'identity.api.ContentLanguages.SUPPORTED, at most ten. NULL for no preference. V1073.';
COMMENT ON COLUMN identity_user.translate_automatically IS
    'Whether the person wants posts in other languages translated automatically. Stored for clients; the '
    'server does not translate. V1073.';
