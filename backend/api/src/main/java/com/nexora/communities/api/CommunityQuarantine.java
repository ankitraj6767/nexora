package com.nexora.communities.api;

import java.time.Instant;
import java.util.UUID;

/**
 * Internal, transactional owner-module port for the staged moderation workflow.
 *
 * <p>Its caller must enforce the current staff permission, distinct approvals,
 * case and decision provenance, exact duration and transactional audit before using it. Nothing here grants
 * staff authority on its own.
 */
public interface CommunityQuarantine {
    /** Closed public code, never free-form staff text or case/report/actor identity. */
    enum PublicReasonCode {
        CHILD_SAFETY,
        TERRORISM_OR_VIOLENT_EXTREMISM,
        NON_CONSENSUAL_INTIMATE_IMAGERY,
        VIOLENT_THREAT,
        HUMAN_EXPLOITATION,
        SELF_HARM_OR_SUICIDE,
        UNDERAGE_USER,
        HATE_SPEECH,
        HARASSMENT_OR_BULLYING,
        GRAPHIC_VIOLENCE,
        SEXUAL_SOLICITATION,
        MALWARE_OR_PHISHING_LINK,
        SCAM_OR_FRAUD,
        PRIVACY_VIOLATION,
        ACCOUNT_COMPROMISED,
        COORDINATED_INAUTHENTIC_BEHAVIOUR,
        HARASSMENT_BRIGADING,
        HARASSMENT_BLOCK_EVASION,
        LEGAL_REMOVAL_REQUEST,
        ADULT_SEXUAL_CONTENT,
        REGULATED_GOODS,
        IMPERSONATION,
        ANIMAL_ABUSE,
        EATING_DISORDER_PROMOTION,
        MISINFORMATION_HARMFUL,
        CIVIC_INTEGRITY,
        PLATFORM_MANIPULATION,
        INTELLECTUAL_PROPERTY,
        SPAM,
        FAKE_ENGAGEMENT,
        SOMETHING_ELSE,
        OFF_TOPIC_OR_COMMUNITY_RULE;

        public static java.util.Optional<PublicReasonCode> parse(String raw) {
            if (raw == null) return java.util.Optional.empty();
            try {
                return java.util.Optional.of(valueOf(raw));
            } catch (IllegalArgumentException unknown) {
                return java.util.Optional.empty();
            }
        }
    }

    /**
     * Applies one exact approved decision to a live community still owned by the case's subject.
     * Same association is idempotent; an active different or legacy quarantine must not be overwritten.
     */
    boolean apply(UUID communityId, UUID expectedOwnerId, UUID caseId, UUID decisionId,
                  Instant appliedAt, Instant expiresAt, PublicReasonCode publicReasonCode);

    /** Reverses only the exact case and decision still holding the quarantine; never restores a deleted row. */
    boolean reverse(UUID communityId, UUID caseId, UUID decisionId, Instant now);
}
