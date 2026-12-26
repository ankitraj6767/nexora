-- Additive, disabled-by-default quarantine member notice and private owner-facing explanation.
-- Existing provenance/no-op rows stay unchanged: no invented reason, explanation or remediation.
-- New decision issuance/confirmation must supply explicit owner-facing text; legacy redress and expiry
-- do not depend on these columns or on feature activation.
ALTER TABLE communities_community
    ADD COLUMN quarantine_public_reason_code varchar(48),
    ADD CONSTRAINT communities_quarantine_public_reason_valid CHECK (
        quarantine_public_reason_code IS NULL OR (
            quarantine_decision_id IS NOT NULL AND quarantine_public_reason_code IN (
            'CHILD_SAFETY',
            'TERRORISM_OR_VIOLENT_EXTREMISM',
            'NON_CONSENSUAL_INTIMATE_IMAGERY',
            'VIOLENT_THREAT',
            'HUMAN_EXPLOITATION',
            'SELF_HARM_OR_SUICIDE',
            'UNDERAGE_USER',
            'HATE_SPEECH',
            'HARASSMENT_OR_BULLYING',
            'GRAPHIC_VIOLENCE',
            'SEXUAL_SOLICITATION',
            'MALWARE_OR_PHISHING_LINK',
            'SCAM_OR_FRAUD',
            'PRIVACY_VIOLATION',
            'ACCOUNT_COMPROMISED',
            'COORDINATED_INAUTHENTIC_BEHAVIOUR',
            'HARASSMENT_BRIGADING',
            'HARASSMENT_BLOCK_EVASION',
            'LEGAL_REMOVAL_REQUEST',
            'ADULT_SEXUAL_CONTENT',
            'REGULATED_GOODS',
            'IMPERSONATION',
            'ANIMAL_ABUSE',
            'EATING_DISORDER_PROMOTION',
            'MISINFORMATION_HARMFUL',
            'CIVIC_INTEGRITY',
            'PLATFORM_MANIPULATION',
            'INTELLECTUAL_PROPERTY',
            'SPAM',
            'FAKE_ENGAGEMENT',
            'SOMETHING_ELSE',
            'OFF_TOPIC_OR_COMMUNITY_RULE'
            )
        )
    );

ALTER TABLE communities_quarantine_receipt
    ADD COLUMN public_reason_code varchar(48),
    ADD CONSTRAINT communities_quarantine_receipt_public_reason_valid CHECK (
        public_reason_code IS NULL OR public_reason_code IN (
            'CHILD_SAFETY',
            'TERRORISM_OR_VIOLENT_EXTREMISM',
            'NON_CONSENSUAL_INTIMATE_IMAGERY',
            'VIOLENT_THREAT',
            'HUMAN_EXPLOITATION',
            'SELF_HARM_OR_SUICIDE',
            'UNDERAGE_USER',
            'HATE_SPEECH',
            'HARASSMENT_OR_BULLYING',
            'GRAPHIC_VIOLENCE',
            'SEXUAL_SOLICITATION',
            'MALWARE_OR_PHISHING_LINK',
            'SCAM_OR_FRAUD',
            'PRIVACY_VIOLATION',
            'ACCOUNT_COMPROMISED',
            'COORDINATED_INAUTHENTIC_BEHAVIOUR',
            'HARASSMENT_BRIGADING',
            'HARASSMENT_BLOCK_EVASION',
            'LEGAL_REMOVAL_REQUEST',
            'ADULT_SEXUAL_CONTENT',
            'REGULATED_GOODS',
            'IMPERSONATION',
            'ANIMAL_ABUSE',
            'EATING_DISORDER_PROMOTION',
            'MISINFORMATION_HARMFUL',
            'CIVIC_INTEGRITY',
            'PLATFORM_MANIPULATION',
            'INTELLECTUAL_PROPERTY',
            'SPAM',
            'FAKE_ENGAGEMENT',
            'SOMETHING_ELSE',
            'OFF_TOPIC_OR_COMMUNITY_RULE'
        )
    );

ALTER TABLE moderation_decision
    ADD COLUMN quarantine_owner_explanation varchar(1000),
    ADD COLUMN quarantine_owner_remediation varchar(500),
    ADD CONSTRAINT moderation_quarantine_owner_text_valid CHECK (
        (quarantine_owner_explanation IS NULL AND quarantine_owner_remediation IS NULL)
        OR (community_enforcement_version IS NOT NULL AND community_enforcement_version = 1
            AND quarantine_owner_explanation IS NOT NULL AND btrim(quarantine_owner_explanation) <> ''
            AND quarantine_owner_remediation IS NOT NULL AND btrim(quarantine_owner_remediation) <> '')
    );

ALTER TABLE moderation_enforcement
    ADD COLUMN quarantine_community_id uuid,
    ADD COLUMN quarantine_owner_explanation varchar(1000),
    ADD COLUMN quarantine_owner_remediation varchar(500),
    ADD CONSTRAINT moderation_enforcement_quarantine_owner_notice_valid CHECK (
        (quarantine_community_id IS NULL AND quarantine_owner_explanation IS NULL
            AND quarantine_owner_remediation IS NULL)
        OR (action = 'COMMUNITY_QUARANTINE' AND quarantine_community_id IS NOT NULL
            AND quarantine_owner_explanation IS NOT NULL AND btrim(quarantine_owner_explanation) <> ''
            AND quarantine_owner_remediation IS NOT NULL AND btrim(quarantine_owner_remediation) <> '')
    );
