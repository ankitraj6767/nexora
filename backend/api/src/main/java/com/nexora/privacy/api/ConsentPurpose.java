package com.nexora.privacy.api;

/**
 * A purpose consent is captured for.
 *
 * <p>Mirrors the {@code privacy_consent_record_purpose_valid} check constraint. Consent is captured
 * <b>per purpose</b> and never as one blanket switch ({@code PRIVACY_MODEL.md} §8.1): agreeing to product
 * analytics is not agreeing to personalisation, and a single toggle would make it impossible to honour
 * the difference even if we wanted to.
 */
public enum ConsentPurpose {

    /** Product analytics. Gated by {@link PrivacySetting#ANALYTICS_TELEMETRY}. */
    ANALYTICS(PrivacySetting.ANALYTICS_TELEMETRY),

    /** Profiling for ranking and recommendations. Gated by {@link PrivacySetting#PERSONALISED_RECOMMENDATIONS}. */
    PERSONALISATION(PrivacySetting.PERSONALISED_RECOMMENDATIONS),

    /**
     * Advertising.
     *
     * <p>No advertising system exists and none is planned in Phase 1–6. The purpose is enumerated because
     * the schema enumerates it, and because a future ad system must find a consent purpose already here
     * rather than inventing a looser one.
     */
    ADVERTISING(null),

    /** Lifecycle and marketing email beyond transactional. */
    MARKETING_EMAIL(null);

    private final PrivacySetting setting;

    ConsentPurpose(PrivacySetting setting) {
        this.setting = setting;
    }

    /**
     * The user-facing setting that expresses this purpose, if there is one.
     *
     * <p>The link matters because the settings screen and the consent ledger are two records of the same
     * decision, and {@code TelemetryConsent} requires them to agree before it permits anything. A purpose
     * with no setting has no way for a user to change their mind in-product, which is why the two that
     * return {@code null} are also the two that nothing collects.
     */
    public PrivacySetting setting() {
        return setting;
    }

    /** The value stored in {@code privacy_consent_record.purpose}. */
    public String storedValue() {
        return name();
    }

    /**
     * Whether this purpose may be pursued for an account in the given age band at all.
     *
     * <p>A hard rule that sits <em>above</em> consent: where this returns false, no setting and no
     * ledger row can permit the purpose. That is the difference between a choice and a limit — a 12-year
     * old cannot consent their way into product analytics, and the code must not offer them the chance
     * to ({@code PRIVACY_MODEL.md} §8.1, §10.1).
     *
     * <p>{@code MINOR_13_17} keeps analytics available because {@code EVENT_SCHEMA.md} §4 allows a
     * restricted consent-gated subset for that band, but loses personalisation entirely: profiling a
     * teenager to increase time spent is the thing being prevented.
     *
     * <p>Worth naming a limitation: the "restricted subset" for {@code MINOR_13_17} is not yet
     * distinguished per event — a 13–17 account that has explicitly opted in is currently treated like
     * any other consenting account for analytics. What keeps that safe today is that the resolved
     * default for {@link PrivacySetting#ANALYTICS_TELEMETRY} is {@code false} for minors, so it takes a
     * deliberate opt-in to reach. Recorded in {@code TODO.md}.
     */
    public boolean availableTo(com.nexora.platform.security.NexoraPrincipal.AgeBand ageBand) {
        if (ageBand == null) {
            // Unknown age reads as the most protected band, matching PrivacyDecisionServiceImpl.
            return false;
        }
        return switch (this) {
            case ANALYTICS -> ageBand != com.nexora.platform.security.NexoraPrincipal.AgeBand.MINOR_UNDER_13;
            case PERSONALISATION, ADVERTISING, MARKETING_EMAIL -> !ageBand.isMinor();
        };
    }
}
