package com.nexora.privacy.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The two properties {@code PRIVACY_MODEL.md} §8.2 states as testable rules.
 *
 * <p>The document names {@code RegionalPolicyResolverTest} as asserting "the strictest-of fallback and that
 * no region gets a weaker default than {@code ROW}". The second of those is a property of the enum rather
 * than of the resolver, so it lives here; the resolver's own behaviour is covered separately.
 */
class PrivacyRegionTest {

    @ParameterizedTest
    @EnumSource(PrivacyRegion.class)
    @DisplayName("no region has a weaker basis than ROW")
    void noRegionIsWeakerThanTheFloor(PrivacyRegion region) {
        PrivacyRegion floor = PrivacyRegion.floor();

        assertThat(region.telemetryBasis().atLeastAsStrictAs(floor.telemetryBasis()))
                .as("%s telemetry basis is weaker than the %s floor", region, floor)
                .isTrue();
        assertThat(region.personalisationBasis().atLeastAsStrictAs(floor.personalisationBasis()))
                .as("%s personalisation basis is weaker than the %s floor", region, floor)
                .isTrue();
    }

    @ParameterizedTest
    @EnumSource(PrivacyRegion.class)
    @DisplayName("no region is stricter than the declared strictest")
    void nothingIsStricterThanTheFallback(PrivacyRegion region) {
        // This is what makes naming the fallback explicitly safe. PrivacyRegion.strictest() is a constant
        // rather than a scan, so this test is what stops a future region being added that is stricter than
        // the value an unresolvable account falls back to — which would make the fallback the permissive
        // choice for that market without anybody editing the fallback.
        PrivacyRegion strictest = PrivacyRegion.strictest();

        assertThat(strictest.telemetryBasis().atLeastAsStrictAs(region.telemetryBasis()))
                .as("%s is stricter than strictest() (%s), so the fallback is no longer the safe one",
                        region, strictest)
                .isTrue();
        assertThat(strictest.personalisationBasis().atLeastAsStrictAs(region.personalisationBasis()))
                .as("%s is stricter than strictest() (%s) for personalisation", region, strictest)
                .isTrue();
    }

    @Test
    @DisplayName("the consent-required regions require opt-in for both purposes")
    void optInRegions() {
        for (PrivacyRegion region : new PrivacyRegion[]{PrivacyRegion.EU_UK, PrivacyRegion.IN}) {
            assertThat(region.telemetryBasis()).isEqualTo(PrivacyRegion.Basis.OPT_IN);
            assertThat(region.personalisationBasis()).isEqualTo(PrivacyRegion.Basis.OPT_IN);
        }
    }

    @Test
    @DisplayName("an unrecognised stored value does not resolve to a permissive default")
    void unknownDoesNotResolve() {
        // fromStored deliberately has no overload that substitutes a default, because "unknown region
        // became the permissive one" is the bug the signature exists to prevent.
        assertThat(PrivacyRegion.fromStored("ATLANTIS")).isEmpty();
        assertThat(PrivacyRegion.fromStored("")).isEmpty();
        assertThat(PrivacyRegion.fromStored(null)).isEmpty();
        assertThat(PrivacyRegion.fromStored("row")).contains(PrivacyRegion.ROW);
        assertThat(PrivacyRegion.fromStored(" eu_uk ")).contains(PrivacyRegion.EU_UK);
    }

    @Test
    @DisplayName("a purpose with no collection starts from opt-in")
    void unusedPurposesAreOptIn() {
        for (PrivacyRegion region : PrivacyRegion.values()) {
            assertThat(region.basisFor(ConsentPurpose.ADVERTISING))
                    .as("%s must not inherit a looser basis for a purpose nothing collects yet", region)
                    .isEqualTo(PrivacyRegion.Basis.OPT_IN);
            assertThat(region.basisFor(ConsentPurpose.MARKETING_EMAIL))
                    .isEqualTo(PrivacyRegion.Basis.OPT_IN);
        }
    }

    @Test
    @DisplayName("analytics is available to teenagers but personalisation is not")
    void ageBandLimits() {
        var under13 = com.nexora.platform.security.NexoraPrincipal.AgeBand.MINOR_UNDER_13;
        var teenager = com.nexora.platform.security.NexoraPrincipal.AgeBand.MINOR_13_17;
        var adult = com.nexora.platform.security.NexoraPrincipal.AgeBand.ADULT_18_PLUS;

        assertThat(ConsentPurpose.ANALYTICS.availableTo(under13)).isFalse();
        assertThat(ConsentPurpose.ANALYTICS.availableTo(teenager)).isTrue();
        assertThat(ConsentPurpose.ANALYTICS.availableTo(adult)).isTrue();

        assertThat(ConsentPurpose.PERSONALISATION.availableTo(teenager)).isFalse();
        assertThat(ConsentPurpose.PERSONALISATION.availableTo(adult)).isTrue();

        // Unknown age reads as the most protected band, matching PrivacyDecisionServiceImpl's
        // "unknown means minor: the protective reading".
        assertThat(ConsentPurpose.ANALYTICS.availableTo(null)).isFalse();
    }

    @Test
    @DisplayName("the minor default for analytics telemetry is off")
    void minorTelemetryDefaultIsOff() {
        // The regression guard for a two-source disagreement: nexora_default_privacy_settings in V1011
        // seeds analytics_telemetry false for minors, while defaultFor did not tighten it, so every
        // minor account without a settings row resolved to true in Java.
        assertThat(PrivacySetting.ANALYTICS_TELEMETRY.defaultFor(true))
                .as("must match the minor branch of nexora_default_privacy_settings")
                .isEqualTo(Boolean.FALSE);
        assertThat(PrivacySetting.ANALYTICS_TELEMETRY.defaultFor(false))
                .as("adults keep the opt-out model, subject to the regional matrix")
                .isEqualTo(Boolean.TRUE);
    }
}
