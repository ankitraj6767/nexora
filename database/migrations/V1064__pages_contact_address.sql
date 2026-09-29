-- =============================================================================
-- V1064 — Page contact address.
-- =============================================================================
-- Pages (brief §23) already carry contact_email, contact_phone, website_url and a
-- call to action (cta_type from a closed set, cta_url) since V1009. The one
-- contact field missing was a street or postal address, which a business page
-- needs for its "Contact" card. Free text, bounded; shown to the same viewers as
-- the email and phone (PageProjector).
--
-- The CTA and website links gained validation in PageContactRules at the same
-- time (cta_url must be https; website_url http(s); no credentials, no dotless
-- hosts). That is application-side only: existing rows are not rewritten, and a
-- CHECK here would refuse legacy values on an unrelated update of the same row.
--
-- Adding a nullable column without a default is a catalogue-only change. No new
-- table: V1050's grants to nexora_app already cover pages_page.
-- =============================================================================
ALTER TABLE pages_page
    ADD COLUMN IF NOT EXISTS contact_address varchar(300) NULL;

COMMENT ON COLUMN pages_page.contact_address IS
    'A free-text street or postal address for the page''s Contact card; NULL when unset. Shown to the '
    'same viewers as contact_email and contact_phone. V1064.';
