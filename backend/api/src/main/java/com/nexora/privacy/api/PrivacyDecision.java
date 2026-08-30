package com.nexora.privacy.api;

import com.nexora.platform.error.ErrorCode;

/**
 * The outcome of a visibility evaluation.
 *
 * <h2>{@code reason} never reaches the client</h2>
 * It is for logs, metrics and tests. Telling a caller "denied because you are blocked" is exactly the leak
 * that returning {@code 404} instead of {@code 403} exists to prevent — and it would let anyone determine
 * that they had been blocked, which turns a safety feature into a notification.
 *
 * <h2>Why there are two shapes of denial</h2>
 * {@link Outcome#DENY_NOT_FOUND} is for cases where the <em>existence</em> of the thing is private: a
 * friends-only post, a private profile. The response is a {@code 404} with the resource's own not-found
 * code, indistinguishable from content that never existed. {@link Outcome#DENY_FORBIDDEN} is for cases
 * where existence is not secret but the action is not permitted — commenting on a post whose author
 * limits comments, for instance, where hiding the post would be absurd since the viewer is looking at it.
 *
 * <p>Choosing wrongly between them is a real bug in both directions: a {@code 403} on a private post
 * confirms the post exists, and a {@code 404} on a comment-permission failure makes the product look
 * broken.
 *
 * @param outcome   allow, or which shape of denial
 * @param errorCode the code to surface; null when allowed
 * @param reason    stable machine-readable reason for logs and tests, never serialised to a client
 * @param rule      which rule decided, so a denial can be explained to an engineer without guesswork
 */
public record PrivacyDecision(Outcome outcome, ErrorCode errorCode, String reason, Rule rule) {

    public enum Outcome {
        ALLOW,
        DENY_FORBIDDEN,
        DENY_NOT_FOUND
    }

    /**
     * The rules, in evaluation order.
     *
     * <p>This enum <b>is</b> the algorithm's ordering, and {@code VisibilityEvaluatorOrderingTest} asserts
     * that a case where several rules would deny reports the earliest one. That matters because the
     * reported rule drives the metric an operator watches during an incident: if a mass of denials shows
     * up as {@code AUDIENCE} when the real cause is {@code ACCOUNT_STATE}, the wrong thing gets
     * investigated.
     */
    public enum Rule {
        /** Deleted or hard-removed content. Checked first: nothing else can resurrect it. */
        DELETED,
        /** A block in either direction. Before everything relational, so no later rule can override it. */
        BLOCK,
        /** Author suspended, banned, deactivated or deleted. */
        ACCOUNT_STATE,
        /**
         * The container the item lives in — a community — does not admit the viewer.
         *
         * <p>Distinct from {@link #AUDIENCE} because the two compose rather than substitute: a community post
         * must satisfy both its author's audience and its community's membership rule, and reporting one as the
         * other would send somebody debugging a withheld post to the wrong setting.
         */
        CONTAINER,
        /** The per-item audience the author chose. */
        AUDIENCE,
        /** The author's standing account-level setting. Narrower of the two wins. */
        SETTING,
        /** Mute and restrict. Shape distribution and interaction, never access. */
        MUTE_RESTRICT,
        /** Moderation safety labels and age gates. */
        LABEL,
        /** Nothing denied. */
        NONE
    }

    private static final PrivacyDecision ALLOWED =
            new PrivacyDecision(Outcome.ALLOW, null, null, Rule.NONE);

    public static PrivacyDecision allow() {
        return ALLOWED;
    }

    /**
     * A denial that hides the resource's existence.
     *
     * @param code the <b>resource's</b> not-found code, so the response is identical to an absent one
     */
    public static PrivacyDecision denyNotFound(ErrorCode code, Rule rule, String reason) {
        return new PrivacyDecision(Outcome.DENY_NOT_FOUND, code, reason, rule);
    }

    public static PrivacyDecision denyForbidden(ErrorCode code, Rule rule, String reason) {
        return new PrivacyDecision(Outcome.DENY_FORBIDDEN, code, reason, rule);
    }

    public boolean isAllowed() {
        return outcome == Outcome.ALLOW;
    }

    public boolean isDenied() {
        return outcome != Outcome.ALLOW;
    }

    /** Throws the corresponding {@link com.nexora.platform.error.NexoraException} when denied. */
    public void enforce() {
        if (isDenied()) {
            throw new com.nexora.platform.error.NexoraException(errorCode);
        }
    }
}
