package com.nexora.analytics.api;

/**
 * Which of the two consent buckets in {@code PRIVACY_MODEL.md} §8.1 an event belongs to.
 *
 * <p>The distinction is <b>purpose</b>, not convenience, and the list of strictly-necessary events does
 * not grow because something was awkward to gate. Two values rather than a boolean so that neither
 * direction can be written as a negation at a call site.
 */
public enum ConsentBucket {

    /**
     * Runs before any consent decision, in every region.
     *
     * <p>Justified only where the service cannot operate safely or at all without it: authentication
     * outcomes, error and offline signals, forced-update prompts, abuse and safety signals, and the
     * performance measurements that tell us whether the product works on the devices people actually
     * hold. Note what this does <em>not</em> license — a necessary event still carries no PII and is
     * still subject to {@code PropertyDenyList}, and it is still dropped for an account under
     * restricted processing.
     */
    NECESSARY,

    /**
     * Serves our improvement and growth rather than the user's immediate request.
     *
     * <p>Screen views, funnels, engagement timings, and anything tied to an actor key for
     * personalisation. Dropped unless consent is affirmatively established for the account, by the rule
     * in {@code com.nexora.analytics.domain.ConsentGate}.
     */
    CONSENT_GATED;

    public boolean requiresConsent() {
        return this == CONSENT_GATED;
    }
}
