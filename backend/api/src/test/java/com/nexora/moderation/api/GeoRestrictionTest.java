package com.nexora.moderation.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The geo-restriction rule on {@link ContentSafety.Label}.
 *
 * <h2>What this closes</h2>
 * {@code blocked_regions} was populated by {@code GEO_RESTRICTION}, carried on the label, documented as "ISO
 * country codes the item is withheld in" — and read by nothing. Every translation into
 * {@code privacy.api.ContentLabel} dropped it. A reviewer could act on a legal demand, watch the case close, and
 * the content stayed visible in the restricted jurisdiction.
 *
 * <h2>The asymmetry is the design, so it is the thing under test</h2>
 * An unknown viewer country withholds. That over-restricts a reader we cannot place, and the alternative —
 * serving content under a legal restriction to someone who may be inside the restricted jurisdiction — is the
 * worse failure. {@link UnknownViewer} pins it in both directions, including the case that makes it safe: an
 * item that is <em>not</em> geo-blocked must be unaffected, or "fail closed" would hide every labelled item from
 * every anonymous reader.
 */
@DisplayName("geo restriction")
class GeoRestrictionTest {

    private static ContentSafety.Label geoBlockedIn(String... countries) {
        return new ContentSafety.Label(
                "GEO_RESTRICTED", false, false, false, List.of(countries), "Unavailable in your country.");
    }

    private static ContentSafety.Label plainLabel(boolean hides) {
        return new ContentSafety.Label("SENSITIVE", hides, false, false, List.of(), null);
    }

    @Nested
    @DisplayName("a known viewer country")
    class KnownViewer {

        @Test
        @DisplayName("is withheld inside a blocked country")
        void withholdsInsideTheRestriction() {
            assertThat(geoBlockedIn("DE", "FR").withheldIn("DE")).isTrue();
            assertThat(geoBlockedIn("DE", "FR").withheldIn("FR")).isTrue();
        }

        @Test
        @DisplayName("is served outside a blocked country")
        void servesOutsideTheRestriction() {
            // The property that makes GEO_RESTRICTION different from CONTENT_REMOVAL. Without it the action is
            // just a removal with a misleading name.
            assertThat(geoBlockedIn("DE", "FR").withheldIn("IN")).isFalse();
            assertThat(geoBlockedIn("DE").withheldIn("GB")).isFalse();
        }

        @Test
        @DisplayName("matches regardless of case or padding on either side")
        void comparisonIsFolded() {
            // The stored value comes from a reviewer's input and the viewer value from a column. Either could
            // carry case or whitespace, and a case-sensitive compare would silently fail to block.
            assertThat(geoBlockedIn("de").withheldIn("DE")).isTrue();
            assertThat(geoBlockedIn("DE").withheldIn("de")).isTrue();
            assertThat(geoBlockedIn(" DE ").withheldIn("DE")).isTrue();
            assertThat(geoBlockedIn("DE").withheldIn(" de ")).isTrue();
        }
    }

    @Nested
    @DisplayName("an unknown viewer country")
    class UnknownViewer {

        @Test
        @DisplayName("is withheld from geo-blocked content")
        void failsClosed() {
            // Deliberate over-restriction. Serving content under a legal restriction to a reader we cannot place
            // is the worse of the two failures, and this codebase already resolves the same tension the same way
            // in RegionalPolicyResolver and in EnforcementService.labelsFor.
            assertThat(geoBlockedIn("DE").withheldIn(null)).isTrue();
            assertThat(geoBlockedIn("DE").withheldIn("")).isTrue();
            assertThat(geoBlockedIn("DE").withheldIn("   ")).isTrue();
        }

        @Test
        @DisplayName("does not affect content that is not geo-blocked at all")
        void doesNotOverReach() {
            // The assertion that keeps fail-closed safe. Without the empty-list short-circuit, every labelled
            // item — sensitive, age-restricted, interstitial — would be hidden from every anonymous reader,
            // because they all have an unknown country.
            assertThat(plainLabel(false).withheldIn(null)).isFalse();
            assertThat(plainLabel(false).withheldIn("DE")).isFalse();
        }

        @Test
        @DisplayName("is unaffected by a null blocked-regions list")
        void toleratesANullList() {
            ContentSafety.Label nullRegions =
                    new ContentSafety.Label("SENSITIVE", false, false, false, null, null);

            assertThat(nullRegions.withheldIn(null)).isFalse();
        }
    }

    @Nested
    @DisplayName("withholdsFrom")
    class Combined {

        @Test
        @DisplayName("withholds when the label hides content, regardless of country")
        void removalStillWins() {
            assertThat(plainLabel(true).withholdsFrom("IN")).isTrue();
            assertThat(plainLabel(true).withholdsFrom(null)).isTrue();
        }

        @Test
        @DisplayName("withholds when only the geo restriction applies")
        void geoAloneIsEnough() {
            // hidesContent is false here: the item was not removed, only restricted. Before this rule existed
            // the translation produced hidesContent=false and the post stayed readable everywhere.
            assertThat(geoBlockedIn("DE").hidesContent()).isFalse();
            assertThat(geoBlockedIn("DE").withholdsFrom("DE")).isTrue();
        }

        @Test
        @DisplayName("serves when neither applies")
        void neitherApplies() {
            assertThat(geoBlockedIn("DE").withholdsFrom("IN")).isFalse();
            assertThat(plainLabel(false).withholdsFrom("IN")).isFalse();
        }

        @Test
        @DisplayName("tolerates a null entry inside the blocked list")
        void toleratesANullEntry() {
            // A null element would NPE a naive equals chain. The list comes from a jsonb column, so a null
            // element is possible in a way a hand-built list is not.
            ContentSafety.Label withNull = new ContentSafety.Label(
                    "GEO_RESTRICTED", false, false, false, java.util.Arrays.asList("DE", null), null);

            assertThat(withNull.withheldIn("DE")).isTrue();
            assertThat(withNull.withheldIn("IN")).isFalse();
        }
    }
}
