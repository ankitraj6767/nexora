package com.nexora.identity.domain;

import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/**
 * Maps an ISO-3166 alpha-2 country to the privacy region profile that governs it.
 *
 * <h2>Why this exists</h2>
 * {@code identity_user.country_code} has been a column since {@code V1002} and <b>nothing ever wrote it</b>. Two
 * features depend on it and both were therefore inert:
 *
 * <ul>
 *   <li>{@code moderation_safety_label.blocked_regions} — a reviewer could issue a {@code GEO_RESTRICTION} and it
 *       changed nothing for any viewer, because no read path had a viewer country to compare against;</li>
 *   <li>{@code EvaluationContext.countryCode} — feature flags can target a country, and the javadoc correctly says
 *       the value comes "from the account, never from a header". It came from a column that was always null, so a
 *       country-targeted rollout matched nobody.</li>
 * </ul>
 *
 * <p>One unpopulated column, two controls that looked implemented. Filling it is the root fix.
 *
 * <h2>The country decides the region, not the other way round</h2>
 * Registration has always accepted a self-declared {@code region} — one of four profiles. A country is strictly
 * more specific, so when both arrive the country wins and the region is derived from it.
 *
 * <p>That is a privacy improvement rather than a tidy-up. A self-declared region with no cross-check is an opt-out
 * from the strictest defaults: an account in Germany could declare {@code ROW} and receive legitimate-interest
 * analytics defaults instead of GDPR opt-in ones. Deriving from the country closes that, and it closes it in the
 * direction that collects less.
 *
 * <p>Unknown or unrecognised countries fall through to {@link #DEFAULT_REGION}, which is what the column already
 * defaults to. Nothing here guesses: an absent country stays absent, and a country we do not recognise is not
 * quietly treated as one we do.
 *
 * <h2>The lists are jurisdictional facts, not configuration</h2>
 * Hard-coded deliberately. Making them runtime configuration would mean a deployment could silently move Germany
 * out of the GDPR profile, and the set of EU/EEA states changes on a timescale of years with a legislative paper
 * trail — a code change with a reviewer is the right ceremony for it. {@code CountryRegionsTest} pins the sizes so
 * a careless edit that drops a member fails the build rather than quietly downgrading a country's protections.
 */
public final class CountryRegions {

    /**
     * The profile for a country we do not recognise, and the column default.
     *
     * <p>{@code ROW} rather than the strictest profile, and this is worth being explicit about because it looks
     * like the wrong choice. {@code PrivacyRegion.strictest()} exists and is used where a region cannot be
     * resolved <em>at decision time</em>. Here the situation is different: this maps a country the user supplied,
     * and mapping an unrecognised one to {@code EU_UK} would apply European law to, say, an account in Brazil —
     * which is not more protective, it is just wrong, and it would make the GDPR cohort unmeasurable.
     *
     * <p>The protective default lives where it belongs: {@code RegionalPolicyResolver} falls back to the strictest
     * profile when it cannot resolve a region at all.
     */
    public static final String DEFAULT_REGION = "ROW";

    /**
     * EU and EEA member states plus the United Kingdom.
     *
     * <p>The UK is in this set rather than one of its own because {@code PrivacyRegion.EU_UK} treats GDPR and UK
     * GDPR as one profile — their engineering requirements are the same and the profile's own javadoc says so.
     * When they diverge enough to need different defaults, they split there first and here second.
     *
     * <p>27 EU members, plus IS/LI/NO for the EEA, plus GB. Not CH: Switzerland has its own FADP and is neither
     * EU nor EEA, so it is deliberately absent and lands in {@code ROW} until somebody decides what its profile
     * should be.
     */
    private static final Set<String> EU_UK_COUNTRIES = Set.of(
            // EU 27
            "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT",
            "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
            // EEA, non-EU
            "IS", "LI", "NO",
            // United Kingdom
            "GB");

    private CountryRegions() {
    }

    /**
     * Normalises a supplied country code, or empty when it is absent or not a plausible alpha-2 code.
     *
     * <p>Validates the <em>shape</em> only — two ASCII letters — and not membership of the ISO list. A code that is
     * well-formed but unassigned maps to {@link #DEFAULT_REGION} and is stored as given, which is the honest
     * outcome: the column records what the account said, and the region records what we concluded from it.
     * Refusing unassigned codes would mean maintaining the full ISO list here purely to reject typos, and a typo
     * already lands in {@code ROW}.
     */
    public static Optional<String> normalise(String countryCode) {
        if (countryCode == null) {
            return Optional.empty();
        }
        String trimmed = countryCode.strip();
        if (trimmed.length() != 2 || !trimmed.chars().allMatch(Character::isLetter)) {
            return Optional.empty();
        }
        return Optional.of(trimmed.toUpperCase(Locale.ROOT));
    }

    /**
     * The region profile governing a country.
     *
     * @param countryCode any case, or null
     * @return the region name, or {@link #DEFAULT_REGION} for an absent or unrecognised country
     */
    public static String regionFor(String countryCode) {
        return normalise(countryCode)
                .map(code -> {
                    if (EU_UK_COUNTRIES.contains(code)) {
                        return "EU_UK";
                    }
                    if ("IN".equals(code)) {
                        return "IN";
                    }
                    if ("US".equals(code)) {
                        // Every US account gets the state-law profile, including residents of states with no
                        // comprehensive privacy statute. Per-state resolution would need a state, which we do not
                        // collect, and the alternative — giving some US accounts the weaker ROW profile — means
                        // guessing that somebody is not in California.
                        return "US_STATE";
                    }
                    return DEFAULT_REGION;
                })
                .orElse(DEFAULT_REGION);
    }

    /**
     * Reconciles a supplied country and a self-declared region.
     *
     * <p>The country wins when present, for the reason in the class javadoc. When it is absent the declared region
     * stands, because that is the only signal there is and refusing registration without a country would break
     * every existing client — the field is additive and optional.
     *
     * @param countryCode    may be null
     * @param declaredRegion may be null, in which case {@link #DEFAULT_REGION} applies
     * @return the region to store
     */
    public static String resolveRegion(String countryCode, String declaredRegion) {
        if (normalise(countryCode).isPresent()) {
            return regionFor(countryCode);
        }
        return declaredRegion == null || declaredRegion.isBlank()
                ? DEFAULT_REGION
                : declaredRegion;
    }

    /** For the test that pins the set sizes. */
    static Set<String> euUkCountries() {
        return EU_UK_COUNTRIES;
    }
}
