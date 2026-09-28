package com.nexora.analytics.api;

/**
 * Whether a consent-gated event may be collected from a {@code MINOR_13_17} account at all.
 *
 * <p>{@code EVENT_SCHEMA.md} §4: a {@code MINOR_13_17} account contributes the strictly-necessary bucket plus a
 * restricted subset of the consent-gated one, with no personalisation feature computation ({@code PRIVACY_MODEL.md}
 * §10.1). This is that subset, declared per event on {@link AnalyticsEventName} so adding an event forces the
 * question. The default is {@link #ADULTS_ONLY}: an event nobody classified is not collected from a minor.
 *
 * <p>Only meaningful for {@link ConsentBucket#CONSENT_GATED} events. A strictly-necessary event is collected from a
 * {@code MINOR_13_17} account regardless, and nothing beyond strictly-necessary is collected from
 * {@code MINOR_UNDER_13} (which the consent verdict already enforces).
 */
public enum MinorEligibility {

    /** Never collected from a {@code MINOR_13_17} account, even with consent. */
    ADULTS_ONLY,

    /**
     * Collected from a consenting {@code MINOR_13_17} account. Reserved for events that describe whether the product
     * worked for the account — sessions, its own uploads, its own setup and settings — and never what content or
     * which people it looked at, engaged with, searched for or watched, which are the personalisation inputs.
     */
    MINOR_13_17_ELIGIBLE
}
