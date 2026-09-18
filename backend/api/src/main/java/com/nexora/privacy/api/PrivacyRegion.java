package com.nexora.privacy.api;

import java.util.Locale;
import java.util.Optional;

/**
 * The regulatory profile that decides a <em>default</em>, and nothing else.
 *
 * <p>Stored on {@code identity_user.region} (validated at signup by {@code AccountDirectoryService},
 * {@code NOT NULL DEFAULT 'ROW'}) and described in {@code PRIVACY_MODEL.md} §8.2.
 *
 * <h2>What this type is allowed to influence</h2>
 * Exactly one thing: whether an absent choice reads as yes or as no. It never overrides a choice the
 * user actually made, and there is no region-specific enforcement code anywhere — the same code path
 * runs for every account and only the default differs ({@code PRIVACY_MODEL.md} §8.2 rule 1). That
 * constraint is the reason this is an enum of defaults rather than a strategy interface: a strategy
 * interface invites per-region behaviour, and per-region behaviour is what drifts until one market
 * quietly stops enforcing something.
 *
 * <h2>Why the basis is a named type rather than a boolean</h2>
 * {@code requiresOptIn} as a bare boolean reads fine at the declaration and terribly at the call
 * site, where {@code if (region.requiresOptIn())} and {@code if (!region.requiresOptIn())} are one
 * keystroke apart and both compile. {@link Basis} makes the two directions different values, and
 * gives {@link Basis#atLeastAsStrictAs} somewhere to live.
 */
public enum PrivacyRegion {

    /** EU/EEA + UK. GDPR / UK GDPR: nothing consent-gated fires until it is granted. */
    EU_UK(Basis.OPT_IN, Basis.OPT_IN),

    /** India. DPDP Act 2023: consent per itemised purpose. */
    IN(Basis.OPT_IN, Basis.OPT_IN),

    /**
     * US state privacy laws (CA, CO, CT, VA, TX, and others as they take effect).
     *
     * <p>Opt-out for product analytics. A {@code Sec-GPC: 1} signal is a withdrawal, and is recorded
     * in {@code privacy_consent_record} with mechanism {@code GPC_SIGNAL} rather than being applied
     * only to the live session — see the note on {@code GPC} handling in {@code PRIVACY_MODEL.md}
     * §8.2.
     *
     * <p>Implemented by {@code GlobalPrivacyControlSignal}. Note that it keys on the {@link Basis} being
     * {@link Basis#OPT_OUT} rather than on this constant, so {@link #ROW} is honoured too — the reasoning is on
     * that class. An earlier version of this comment said no GPC reader existed, which was true for as long as
     * the mechanism value sat in the schema with nothing writing it.
     */
    US_STATE(Basis.OPT_OUT, Basis.OPT_OUT),

    /** Rest of world. Legitimate-interest default with a prominent opt-out in settings. */
    ROW(Basis.OPT_OUT, Basis.OPT_OUT);

    /**
     * Whether an absent choice reads as consent.
     *
     * <p>Ordered deliberately so {@link #atLeastAsStrictAs} can be written once. {@code OPT_IN} is
     * stricter than {@code OPT_OUT}.
     */
    public enum Basis {
        /** Silence means no. Nothing consent-gated is collected until a decision is recorded. */
        OPT_IN,
        /** Silence means yes, with a working opt-out. */
        OPT_OUT;

        public boolean atLeastAsStrictAs(Basis other) {
            // OPT_IN ordinal 0, OPT_OUT ordinal 1, and this is the one place that relies on it.
            // Compared here rather than at call sites precisely so there is one place to be wrong.
            return this.ordinal() <= other.ordinal();
        }

        public boolean requiresRecordedConsent() {
            return this == OPT_IN;
        }
    }

    private final Basis telemetry;
    private final Basis personalisation;

    PrivacyRegion(Basis telemetry, Basis personalisation) {
        this.telemetry = telemetry;
        this.personalisation = personalisation;
    }

    /** The basis for product-analytics telemetry ({@code privacy.data.analytics_telemetry}). */
    public Basis telemetryBasis() {
        return telemetry;
    }

    /**
     * The basis for personalisation feature computation
     * ({@code privacy.data.personalised_recommendations}).
     */
    public Basis personalisationBasis() {
        return personalisation;
    }

    /**
     * The basis for a given purpose.
     *
     * <p>Dispatches rather than exposing the two fields separately, so a caller cannot read the
     * telemetry basis while deciding a personalisation question. The two happen to be equal for all four
     * profiles today, which is exactly why the mistake would be invisible.
     */
    public Basis basisFor(ConsentPurpose purpose) {
        return switch (purpose) {
            case ANALYTICS -> telemetry;
            case PERSONALISATION -> personalisation;
            // Nothing collects these, and if anything ever does it starts from the strictest basis
            // rather than inheriting whichever of the two above happened to be looser.
            case ADVERTISING, MARKETING_EMAIL -> Basis.OPT_IN;
        };
    }

    /**
     * The profile applied when the region cannot be established.
     *
     * <p>Named explicitly rather than computed by scanning for the strictest member. A scan needs a
     * tie-break — {@link #EU_UK} and {@link #IN} have identical bases — and a tie-break over
     * {@code ordinal()} is a rule nobody can see at the call site. {@code PrivacyRegionTest} asserts
     * that no member is stricter than what this returns, which is the property that actually matters
     * and which a scan would only appear to guarantee.
     *
     * <p>{@code EU_UK} rather than a synthetic {@code UNKNOWN} member because the value is also
     * written to {@code privacy_consent_record.region}, whose check constraint enumerates the four
     * real profiles. A fifth member would have to be excluded from that column by hand.
     */
    public static PrivacyRegion strictest() {
        return EU_UK;
    }

    /**
     * The floor. No member may be weaker than this one ({@code PRIVACY_MODEL.md} §8.2 rule 2).
     *
     * <p>Exposed so the test that enforces the rule does not have to name {@code ROW} itself, which
     * would make the test restate the thing it is checking.
     */
    public static PrivacyRegion floor() {
        return ROW;
    }

    /**
     * Parses a stored or client-supplied region.
     *
     * <p>{@link Optional#empty()} rather than a default on an unrecognised value, so the caller has to
     * decide. Callers that want the protective reading use {@link #strictest()}; there is no overload
     * that silently substitutes it, because "unknown region became the permissive one" is precisely
     * the bug this signature exists to prevent.
     */
    public static Optional<PrivacyRegion> fromStored(String stored) {
        if (stored == null || stored.isBlank()) {
            return Optional.empty();
        }
        try {
            return Optional.of(valueOf(stored.strip().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }
}
