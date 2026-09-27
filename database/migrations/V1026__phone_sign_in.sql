-- ============================================================================
-- V1026 - Phone numbers: sign-in by text message
--
-- `identity_phone` (V1002) and the SMS channel on `auth_otp_challenge` have
-- existed since the first migration with nothing writing them. This adds the two
-- facts the phone flows need that the schema could not already express.
--
-- 1. A PHONE_SIGN_IN purpose for one-time codes.
--
--    Separate from PHONE_VERIFICATION deliberately. The challenge is keyed on
--    (destination hash, purpose), so a sign-in code and an add-this-number code
--    for the same number are independent: requesting one never supersedes the
--    other, and a code texted to prove ownership can never be redeemed as a
--    sign-in (or the reverse). One purpose for both would make "add a number"
--    a way to mint a sign-in code for it.
--
-- 2. The first factor on a half-completed login.
--
--    `auth_mfa_challenge` was written when a password was the only first factor,
--    so MfaService completed every login with amr = [pwd, otp]. A phone sign-in
--    that then asks for TOTP must not be recorded as a password sign-in: the
--    sessions screen and the sign-in history would tell the owner a password was
--    used when it was not, which is precisely the wrong thing to say to somebody
--    checking whether their password leaked. Existing rows are password logins,
--    hence the default.
--
-- Additive only: a new CHECK value and a defaulted column. The previous release
-- neither writes PHONE_SIGN_IN nor reads first_factor, so rollback is safe.
-- ============================================================================

ALTER TABLE auth_otp_challenge DROP CONSTRAINT auth_otp_challenge_purpose_valid;
ALTER TABLE auth_otp_challenge ADD CONSTRAINT auth_otp_challenge_purpose_valid CHECK (purpose IN (
    'EMAIL_VERIFICATION', 'PHONE_VERIFICATION', 'LOGIN_MFA',
    'DEVICE_VERIFICATION', 'CONTACT_CHANGE', 'ACCOUNT_RECOVERY', 'PHONE_SIGN_IN'
));

ALTER TABLE auth_mfa_challenge
    ADD COLUMN first_factor varchar(16) NOT NULL DEFAULT 'pwd';
ALTER TABLE auth_mfa_challenge
    ADD CONSTRAINT auth_mfa_challenge_first_factor_valid CHECK (first_factor IN ('pwd', 'sms'));

COMMENT ON COLUMN auth_mfa_challenge.first_factor IS
    'The AMR value of the factor that opened this challenge: pwd (password) or sms (phone code).';
