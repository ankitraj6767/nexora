package com.nexora.identity.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The country to privacy-region mapping.
 *
 * <h2>Why this is worth pinning</h2>
 * A mistake here silently downgrades a person's legal protections. Dropping {@code DE} from the EU set does not
 * fail anything: German accounts simply start receiving legitimate-interest analytics defaults instead of GDPR
 * opt-in ones, and nothing surfaces it. There is no test that can catch that from the outside, because the
 * resulting behaviour is internally consistent — which is exactly why the set membership is asserted directly.
 */
@DisplayName("country to region")
class CountryRegionsTest {

    @Nested
    @DisplayName("region resolution")
    class Regions {

        @Test
        @DisplayName("EU, EEA and UK countries get the GDPR profile")
        void euEeaAndUk() {
            for (String country : new String[] {"DE", "FR", "IE", "PL", "SE", "NO", "IS", "LI", "GB"}) {
                assertThat(CountryRegions.regionFor(country))
                        .as("%s must receive the EU_UK profile", country)
                        .isEqualTo("EU_UK");
            }
        }

        @Test
        @DisplayName("India gets the DPDP profile and the US gets the state-law profile")
        void indiaAndUnitedStates() {
            assertThat(CountryRegions.regionFor("IN")).isEqualTo("IN");
            assertThat(CountryRegions.regionFor("US")).isEqualTo("US_STATE");
        }

        @Test
        @DisplayName("Switzerland is deliberately not in the EU set")
        void switzerlandIsRestOfWorld() {
            // Not an oversight. Switzerland is neither EU nor EEA and has its own FADP, so it lands in ROW until
            // somebody decides what its profile should be. Pinned so that "surely CH belongs with the others"
            // is a deliberate change rather than a plausible-looking patch.
            assertThat(CountryRegions.regionFor("CH")).isEqualTo("ROW");
        }

        @Test
        @DisplayName("an unrecognised or absent country is rest-of-world")
        void unknownIsRestOfWorld() {
            assertThat(CountryRegions.regionFor("BR")).isEqualTo("ROW");
            assertThat(CountryRegions.regionFor(null)).isEqualTo("ROW");
            assertThat(CountryRegions.regionFor("ZZ")).isEqualTo("ROW");
        }

        @Test
        @DisplayName("case and surrounding space do not matter")
        void foldsInput() {
            assertThat(CountryRegions.regionFor("de")).isEqualTo("EU_UK");
            assertThat(CountryRegions.regionFor(" Fr ")).isEqualTo("EU_UK");
        }
    }

    @Nested
    @DisplayName("normalisation")
    class Normalisation {

        @Test
        @DisplayName("accepts a two-letter code and upper-cases it")
        void acceptsAlpha2() {
            assertThat(CountryRegions.normalise("in")).contains("IN");
            assertThat(CountryRegions.normalise(" gb ")).contains("GB");
        }

        @Test
        @DisplayName("rejects anything that is not two letters")
        void rejectsEverythingElse() {
            // Shape only. A well-formed but unassigned code is accepted and maps to ROW, which is the same
            // outcome a typo should have — see the class javadoc on CountryRegions.
            assertThat(CountryRegions.normalise(null)).isEmpty();
            assertThat(CountryRegions.normalise("")).isEmpty();
            assertThat(CountryRegions.normalise("I")).isEmpty();
            assertThat(CountryRegions.normalise("IND")).isEmpty();
            assertThat(CountryRegions.normalise("I1")).isEmpty();
            assertThat(CountryRegions.normalise("--")).isEmpty();
        }
    }

    @Nested
    @DisplayName("reconciling a country with a declared region")
    class Reconciliation {

        @Test
        @DisplayName("the country wins over a self-declared region")
        void countryOverridesDeclaredRegion() {
            // The assertion that closes the opt-out. Without it, an account in Germany can declare ROW and
            // receive legitimate-interest analytics defaults instead of GDPR opt-in ones — a privacy downgrade
            // the client chooses for itself.
            assertThat(CountryRegions.resolveRegion("DE", "ROW")).isEqualTo("EU_UK");
            assertThat(CountryRegions.resolveRegion("IN", "US_STATE")).isEqualTo("IN");
        }

        @Test
        @DisplayName("a declared region stands when no country is supplied")
        void declaredRegionSurvivesWithoutACountry() {
            // The field is additive and optional, so every existing client keeps working unchanged.
            assertThat(CountryRegions.resolveRegion(null, "EU_UK")).isEqualTo("EU_UK");
            assertThat(CountryRegions.resolveRegion("  ", "IN")).isEqualTo("IN");
        }

        @Test
        @DisplayName("neither supplied falls back to rest-of-world")
        void bothAbsent() {
            assertThat(CountryRegions.resolveRegion(null, null))
                    .isEqualTo(CountryRegions.DEFAULT_REGION);
            assertThat(CountryRegions.resolveRegion(null, "")).isEqualTo("ROW");
        }

        @Test
        @DisplayName("a malformed country does not discard the declared region")
        void malformedCountryDoesNotOverride() {
            // A typo must not silently move an EU account to ROW. Normalisation rejects the value, so the
            // declared region stands rather than being replaced by the unrecognised-country default.
            assertThat(CountryRegions.resolveRegion("XYZ", "EU_UK")).isEqualTo("EU_UK");
        }
    }

    @Nested
    @DisplayName("set membership")
    class Membership {

        @Test
        @DisplayName("the EU/EEA/UK set has 31 members")
        void setSizeIsPinned() {
            // 27 EU + IS/LI/NO + GB. A count rather than a list comparison, so adding a member is a one-line
            // change here while dropping one still fails. The failure mode this guards is a careless edit
            // silently downgrading a country's protections, which nothing else would surface.
            assertThat(CountryRegions.euUkCountries()).hasSize(31);
        }

        @Test
        @DisplayName("every member is a well-formed upper-case alpha-2 code")
        void membersAreWellFormed() {
            // A lower-case entry would never match, because regionFor upper-cases its input before the lookup.
            // That failure is invisible: the country simply resolves to ROW.
            assertThat(CountryRegions.euUkCountries())
                    .allSatisfy(code -> assertThat(code).matches("^[A-Z]{2}$"));
        }
    }
}
