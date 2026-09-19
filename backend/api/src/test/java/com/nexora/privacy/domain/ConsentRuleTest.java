package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.security.NexoraPrincipal.AccountState;
import com.nexora.platform.security.NexoraPrincipal.AgeBand;
import com.nexora.privacy.api.ConsentDecision;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.PrivacyRegion;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.api.TelemetryConsent.Reason;
import com.nexora.privacy.api.TelemetryConsent.Verdict;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.time.Instant;
import java.util.EnumMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The consent decision matrix.
 *
 * <p>{@code PRIVACY_MODEL.md} §9 names {@code EventIngestConsentTest} as the mechanism that proves consent
 * gating drops rather than buffers. This is the half of that claim which can be checked without a database:
 * the rule itself. The ingestion half — that a refused event produces no row — is
 * {@code EventIngestServiceTest}.
 */
class ConsentRuleTest {

    private static final UUID USER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final Instant NOW = Instant.parse("2026-08-30T12:00:00Z");

    // ------------------------------------------------------------------ hard limits

    @Nested
    @DisplayName("limits that no consent can override")
    class HardLimits {

        @Test
        @DisplayName("restricted processing refuses every purpose, even with an explicit grant")
        void restrictedProcessingWins() {
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "ROW", true),
                    settings(true, true, false),
                    granted(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isFalse();
            assertThat(verdict.reason()).isEqualTo(Reason.DENIED_RESTRICTED_PROCESSING);
        }

        @Test
        @DisplayName("an under-13 account is refused analytics however loudly it consents")
        void under13RefusedAnalytics() {
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.MINOR_UNDER_13, "US_STATE", false),
                    settings(true, true, true),
                    granted(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isFalse();
            assertThat(verdict.reason()).isEqualTo(Reason.DENIED_MINOR);
        }

        @Test
        @DisplayName("a 13-17 account keeps analytics but loses personalisation")
        void teenagerKeepsAnalyticsLosesPersonalisation() {
            AccountDirectory.Account teenager = account(AgeBand.MINOR_13_17, "US_STATE", false);

            assertThat(ConsentRule.decide(teenager, settings(true, true, true),
                    Optional.empty(), ConsentPurpose.ANALYTICS, NOW).permitted())
                    .as("analytics is available to 13-17 with an explicit opt-in")
                    .isTrue();

            Verdict personalisation = ConsentRule.decide(teenager,
                    settings(true, true, true), granted(), ConsentPurpose.PERSONALISATION, NOW);
            assertThat(personalisation.permitted()).isFalse();
            assertThat(personalisation.reason()).isEqualTo(Reason.DENIED_MINOR);
        }

        @ParameterizedTest
        @EnumSource(value = ConsentPurpose.class, names = {"ADVERTISING", "MARKETING_EMAIL"})
        @DisplayName("a purpose with no user-facing setting is always refused")
        void purposeWithoutSettingIsRefused(ConsentPurpose purpose) {
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "ROW", false),
                    settings(true, true, false),
                    granted(),
                    purpose,
                    NOW);

            assertThat(verdict.permitted())
                    .as("nothing collects for %s, and it has no way for a user to change their mind",
                            purpose)
                    .isFalse();
        }
    }

    // ------------------------------------------------------------------ withdrawal

    @Nested
    @DisplayName("a recorded refusal")
    class RecordedRefusal {

        @Test
        @DisplayName("beats an explicit grant in the settings row")
        void withdrawalBeatsExplicitSettingGrant() {
            // The disagreement that matters: settings say yes, the ledger says taken back. Refusing is
            // what makes a withdrawal effective the moment it lands, rather than once every store agrees.
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "ROW", false),
                    settings(true, true, false),
                    ledger(ConsentDecision.Outcome.WITHDRAWN, null),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isFalse();
            assertThat(verdict.reason()).isEqualTo(Reason.DENIED_WITHDRAWN);
        }

        @Test
        @DisplayName("distinguishes an outright denial from a withdrawal")
        void denialAndWithdrawalAreDifferentReasons() {
            Verdict denied = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "ROW", false), settings(true, false, false),
                    ledger(ConsentDecision.Outcome.DENIED, null), ConsentPurpose.ANALYTICS, NOW);

            assertThat(denied.reason())
                    .as("only a withdrawal means we once had a basis for data we may still hold")
                    .isEqualTo(Reason.DENIED_EXPLICITLY);
        }

        @Test
        @DisplayName("an expired grant is not a grant")
        void expiredGrantRefuses() {
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "EU_UK", false),
                    settings(null, false, false),
                    ledger(ConsentDecision.Outcome.GRANTED, NOW.minusSeconds(60)),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isFalse();
            assertThat(verdict.reason()).isEqualTo(Reason.DENIED_WITHDRAWN);
        }
    }

    // ------------------------------------------------------------------ explicit choice

    @Nested
    @DisplayName("an explicit choice")
    class ExplicitChoice {

        @Test
        @DisplayName("is honoured in an opt-in region without any ledger row")
        void explicitGrantSufficesInOptInRegion() {
            // Otherwise the settings toggle would be decorative for every European account: the ledger is
            // only written when somebody changes a setting, so requiring a row here would refuse anybody
            // who had consented before the ledger existed.
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "EU_UK", false),
                    settings(true, true, false),
                    Optional.empty(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isTrue();
            assertThat(verdict.reason()).isEqualTo(Reason.GRANTED_EXPLICITLY);
        }

        @Test
        @DisplayName("refuses in an opt-out region, where the default would have permitted")
        void explicitDenialBeatsPermissiveRegionalDefault() {
            // PRIVACY_MODEL.md §8.2 rule 3. Getting the order wrong here would keep measuring a user in
            // ROW or the US who had turned telemetry off — the single most likely way to break this.
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "ROW", false),
                    settings(false, true, false),
                    Optional.empty(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isFalse();
            assertThat(verdict.reason()).isEqualTo(Reason.DENIED_EXPLICITLY);
        }
    }

    // ------------------------------------------------------------------ regional defaults

    @Nested
    @DisplayName("when the user has chosen nothing")
    class RegionalDefault {

        @ParameterizedTest
        @EnumSource(value = PrivacyRegion.class, names = {"EU_UK", "IN"})
        @DisplayName("an opt-in region refuses silence")
        void optInRegionsRefuseSilence(PrivacyRegion region) {
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, region.name(), false),
                    settings(true, false, false),
                    Optional.empty(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted())
                    .as("%s requires a recorded decision; a permissive product default is not one", region)
                    .isFalse();
            assertThat(verdict.reason()).isEqualTo(Reason.DENIED_NO_RECORDED_CONSENT);
        }

        @ParameterizedTest
        @EnumSource(value = PrivacyRegion.class, names = {"US_STATE", "ROW"})
        @DisplayName("an opt-out region permits silence, and says so was a default")
        void optOutRegionsPermitSilence(PrivacyRegion region) {
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, region.name(), false),
                    settings(true, false, false),
                    Optional.empty(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isTrue();
            assertThat(verdict.reason())
                    .as("counted apart from an explicit grant, so the share of telemetry resting on a "
                            + "default rather than a decision is measurable")
                    .isEqualTo(Reason.GRANTED_BY_REGIONAL_DEFAULT);
        }

        @Test
        @DisplayName("a ledger grant in an opt-in region counts as explicit")
        void bannerGrantPermitsInOptInRegion() {
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "EU_UK", false),
                    settings(null, false, false),
                    granted(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isTrue();
            assertThat(verdict.reason()).isEqualTo(Reason.GRANTED_EXPLICITLY);
        }

        @Test
        @DisplayName("a minor in an opt-out region is still refused by the age default")
        void minorDefaultSurvivesAPermissiveRegion() {
            // This is the regression guard for the bug this module was built on top of: PrivacySetting
            // .defaultFor did not tighten ANALYTICS_TELEMETRY for minors, so a teenager with no settings
            // row in ROW or the US was opted in to product analytics by default, disagreeing with the
            // database's own seed function.
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.MINOR_13_17, "ROW", false),
                    settings(null, false, true),
                    Optional.empty(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.permitted()).isFalse();
            assertThat(verdict.reason()).isEqualTo(Reason.DENIED_NO_RECORDED_CONSENT);
        }
    }

    // ------------------------------------------------------------------ region resolution

    @Nested
    @DisplayName("region resolution inside the rule")
    class RegionResolution {

        @Test
        @DisplayName("an unparseable stored region falls back to the strictest profile")
        void unknownRegionIsStrictest() {
            Verdict verdict = ConsentRule.decide(
                    account(AgeBand.ADULT_18_PLUS, "ATLANTIS", false),
                    settings(true, false, false),
                    Optional.empty(),
                    ConsentPurpose.ANALYTICS,
                    NOW);

            assertThat(verdict.region()).isEqualTo(PrivacyRegion.strictest());
            assertThat(verdict.permitted())
                    .as("an unresolvable region must not inherit the permissive default")
                    .isFalse();
        }
    }

    // ------------------------------------------------------------------ fixtures

    private static AccountDirectory.Account account(AgeBand ageBand, String region,
                                                   boolean restrictedProcessing) {
        return new AccountDirectory.Account(
                USER, "someone", "Someone", AccountState.ACTIVE, ageBand,
                "en-IN", "Asia/Kolkata", region, null, restrictedProcessing, false);
    }

    /**
     * @param analytics the resolved telemetry flag, or null to use the age-band default
     * @param explicit  whether the user chose it
     */
    private static PrivacySettings settings(Boolean analytics, boolean explicit, boolean minor) {
        Map<PrivacySetting, Object> values = new EnumMap<>(PrivacySetting.class);
        for (PrivacySetting setting : PrivacySetting.values()) {
            values.put(setting, setting.defaultFor(minor));
        }
        if (analytics != null) {
            values.put(PrivacySetting.ANALYTICS_TELEMETRY, analytics);
            values.put(PrivacySetting.PERSONALISED_RECOMMENDATIONS, analytics);
        }
        Set<String> explicitKeys = explicit
                ? Set.of(PrivacySetting.ANALYTICS_TELEMETRY.key(),
                         PrivacySetting.PERSONALISED_RECOMMENDATIONS.key())
                : Set.of();
        return new PrivacySettings(USER, values, explicitKeys, minor);
    }

    private static Optional<ConsentDecision> granted() {
        return ledger(ConsentDecision.Outcome.GRANTED, null);
    }

    private static Optional<ConsentDecision> ledger(ConsentDecision.Outcome outcome, Instant expiresAt) {
        return Optional.of(new ConsentDecision(outcome, 1, "ROW", NOW.minusSeconds(3600), expiresAt));
    }
}
