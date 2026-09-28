-- =============================================================================
-- V1047 — Phone-first registration codes, and multi-part data exports.
-- =============================================================================
--
-- 1. A PHONE_REGISTRATION purpose for one-time codes.
--
--    POST /api/v1/auth/register/phone/start texts a code that proves the number
--    before an account exists. Separate from PHONE_SIGN_IN and PHONE_VERIFICATION
--    for the reason V1026 gave: challenges are keyed on (destination hash,
--    purpose), so a registration code can never be redeemed as a sign-in or an
--    add-this-number code, and requesting one never supersedes the others.
--    Phone password recovery reuses ACCOUNT_RECOVERY, which V1002 already allows.
--
-- 2. Export parts.
--
--    privacy_data_request holds one export_object_key and one manifest_hash. An
--    export that now carries media originals can exceed the configured part size
--    (nexora.users.export.max-part-bytes), so it is split into numbered ZIPs, each
--    with its own manifest. One row per part; part 1 is also mirrored onto the
--    request row, which is what keeps the single-part download contract and the
--    expiry/erasure paths that read export_object_key working unchanged.
--    Keys stay under {userId}/{requestId}/ so deletePrefix(userId + "/") still
--    reaches every part.
-- =============================================================================

ALTER TABLE auth_otp_challenge DROP CONSTRAINT auth_otp_challenge_purpose_valid;
ALTER TABLE auth_otp_challenge ADD CONSTRAINT auth_otp_challenge_purpose_valid CHECK (purpose IN (
    'EMAIL_VERIFICATION', 'PHONE_VERIFICATION', 'LOGIN_MFA',
    'DEVICE_VERIFICATION', 'CONTACT_CHANGE', 'ACCOUNT_RECOVERY', 'PHONE_SIGN_IN',
    'PHONE_REGISTRATION'
));

CREATE TABLE privacy_data_request_part (
    request_id    uuid         NOT NULL REFERENCES privacy_data_request(id) ON DELETE CASCADE,
    part_number   smallint     NOT NULL,
    object_key    varchar(500) NOT NULL,
    manifest_hash bytea        NOT NULL,
    byte_size     bigint       NOT NULL,
    created_at    timestamptz  NOT NULL DEFAULT now(),

    CONSTRAINT privacy_data_request_part_pkey PRIMARY KEY (request_id, part_number),
    CONSTRAINT privacy_data_request_part_number_valid CHECK (part_number BETWEEN 1 AND 999),
    CONSTRAINT privacy_data_request_part_size_valid CHECK (byte_size >= 0)
);
