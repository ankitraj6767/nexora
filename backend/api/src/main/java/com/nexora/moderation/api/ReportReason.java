package com.nexora.moderation.api;

import java.util.Locale;
import java.util.Optional;

/**
 * The reasons somebody can give for reporting something.
 *
 * <h2>A closed set, mirroring the policy taxonomy's keys</h2>
 * The severities, SLAs and routing live in {@code moderation_policy.taxonomy} because those change
 * operationally. The <em>vocabulary</em> lives here because two things need it to be closed: a client has to
 * render a finite report form, and a reason that lands in no queue is a report that silently goes nowhere.
 * A typo is a compile error rather than a case nobody ever reviews.
 *
 * <p>{@code PolicyCatalogueTest} asserts that every constant here has an entry in the seeded taxonomy and
 * vice versa, so the two cannot drift.
 *
 * <h2>Why these are the reasons, and why {@code SOMETHING_ELSE} exists</h2>
 * Thirty-one specific reasons plus one catch-all. The specific ones matter because the reason chosen
 * determines the queue, the SLA and the reviewer's minimum role — "spam" and "child safety" are not the
 * same workflow, and a single "report" button that routed everything to one queue would put a fifteen-minute
 * case behind a two-day one.
 *
 * <p>{@code SOMETHING_ELSE} exists because a taxonomy is always incomplete and a person watching something
 * happen to them should never be unable to report it for want of the right word. It is severity 2 and goes
 * to a slow queue, which is honest: an unclassified report genuinely is harder to action.
 *
 * <h2>What is deliberately absent</h2>
 * There is no "I disagree with this" and no "offensive". Both would be used overwhelmingly for content that
 * breaks no rule, and every one of those reports is reviewer time taken from a real case. Disagreement is
 * served by muting, unfollowing, blocking and "not interested" — all of which exist and none of which
 * involves a moderator.
 */
public enum ReportReason {

    // ---- severity 5: immediate escalation --------------------------------------------------------
    /**
     * Bypasses queue ordering entirely and pages the on-call. Triage scoring is skipped so that no
     * computed score can lower its priority.
     */
    CHILD_SAFETY(true),
    TERRORISM_OR_VIOLENT_EXTREMISM(true),

    // ---- severity 5: critical queue --------------------------------------------------------------
    NON_CONSENSUAL_INTIMATE_IMAGERY(false),
    VIOLENT_THREAT(false),
    HUMAN_EXPLOITATION(false),
    SELF_HARM_OR_SUICIDE(false),
    UNDERAGE_USER(false),

    // ---- severity 4 ------------------------------------------------------------------------------
    HATE_SPEECH(false),
    HARASSMENT_OR_BULLYING(false),
    GRAPHIC_VIOLENCE(false),
    SEXUAL_SOLICITATION(false),
    MALWARE_OR_PHISHING_LINK(false),
    SCAM_OR_FRAUD(false),
    PRIVACY_VIOLATION(false),
    ACCOUNT_COMPROMISED(false),
    COORDINATED_INAUTHENTIC_BEHAVIOUR(false),
    HARASSMENT_BRIGADING(false),
    HARASSMENT_BLOCK_EVASION(false),
    LEGAL_REMOVAL_REQUEST(false),

    // ---- severity 3 ------------------------------------------------------------------------------
    ADULT_SEXUAL_CONTENT(false),
    REGULATED_GOODS(false),
    IMPERSONATION(false),
    ANIMAL_ABUSE(false),
    EATING_DISORDER_PROMOTION(false),
    MISINFORMATION_HARMFUL(false),
    CIVIC_INTEGRITY(false),
    PLATFORM_MANIPULATION(false),

    // ---- severity 2 ------------------------------------------------------------------------------
    INTELLECTUAL_PROPERTY(false),
    SPAM(false),
    FAKE_ENGAGEMENT(false),
    SOMETHING_ELSE(false),

    // ---- severity 1 ------------------------------------------------------------------------------
    OFF_TOPIC_OR_COMMUNITY_RULE(false);

    private final boolean immediateEscalation;

    ReportReason(boolean immediateEscalation) {
        this.immediateEscalation = immediateEscalation;
    }

    /**
     * Whether this reason bypasses triage entirely.
     *
     * <p>Held here rather than read from the taxonomy, deliberately. Everything else about a reason is
     * operational and belongs in data; this one property is a commitment, and a configuration change that
     * accidentally de-escalated child safety would be the single worst bug this system could have. Making it
     * a compiled constant means it cannot be turned off by an insert.
     */
    public boolean isImmediateEscalation() {
        return immediateEscalation;
    }

    /**
     * Whether reporting this requires the reporter to be able to see the content.
     *
     * <p>All of them do, and the method exists so the intake path reads as an explicit check rather than an
     * unstated assumption. A report on content the reporter cannot see is either a mistake or an attempt to
     * confirm that a private post exists.
     */
    public boolean requiresVisibleTarget() {
        return true;
    }

    /** Case-insensitive parse that never throws — an unknown value is simply not a reason. */
    public static Optional<ReportReason> parse(String value) {
        if (value == null || value.isBlank()) {
            return Optional.empty();
        }
        try {
            return Optional.of(valueOf(value.trim().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }
}
