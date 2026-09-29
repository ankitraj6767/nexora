package com.nexora.creators.domain;

import com.nexora.creators.api.MonetizationReadiness;
import com.nexora.creators.api.MonetizationReadiness.Check;
import com.nexora.creators.api.MonetizationReadiness.Status;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

/** The readiness checklist: every rule, the thresholds, and that nothing here ever claims monetization exists. */
@DisplayName("monetization readiness rules")
class MonetizationReadinessRulesTest {

    private static final Instant NOW = Instant.parse("2026-09-18T12:00:00Z");
    private static final MonetizationReadinessProperties DEFAULTS = MonetizationReadinessProperties.defaults();

    /** An account that meets every default threshold. */
    private static MonetizationReadinessRules.Facts ready() {
        return new MonetizationReadinessRules.Facts(true, NOW.minus(Duration.ofDays(400)), 5_000,
                true, true, true, 0.0);
    }

    private static Map<String, Check> byKey(MonetizationReadiness readiness) {
        return readiness.checks().stream().collect(Collectors.toMap(Check::key, Function.identity()));
    }

    @Test
    @DisplayName("an account meeting every threshold is ready, and monetization is still not available")
    void readyButNotAvailable() {
        MonetizationReadiness result = MonetizationReadinessRules.evaluate(ready(), DEFAULTS, NOW);

        assertThat(result.ready()).isTrue();
        assertThat(result.available()).isFalse();
        assertThat(result.evaluatedAt()).isEqualTo(NOW);
        assertThat(result.checks()).extracting(Check::key).containsExactly(
                "PROFESSIONAL_ACCOUNT", "ACCOUNT_AGE", "FOLLOWERS", "VERIFIED_EMAIL", "VERIFIED_PHONE",
                "SECOND_FACTOR", "GOOD_STANDING", "COMMUNITY_GUIDELINES");
    }

    @Test
    @DisplayName("defaults: 30 days, 1,000 followers, phone and second factor required")
    void defaults() {
        assertThat(DEFAULTS.minAccountAge()).isEqualTo(Duration.ofDays(30));
        assertThat(DEFAULTS.minFollowers()).isEqualTo(1_000L);
        assertThat(DEFAULTS.requireVerifiedPhone()).isTrue();
        assertThat(DEFAULTS.requireSecondFactor()).isTrue();
        // Negative values are configuration mistakes and fall back rather than loosening the checklist.
        MonetizationReadinessProperties odd = new MonetizationReadinessProperties(Duration.ofDays(-1), -5L, null, null);
        assertThat(odd.minAccountAge()).isEqualTo(Duration.ofDays(30));
        assertThat(odd.minFollowers()).isEqualTo(1_000L);
    }

    @Test
    @DisplayName("account age is whole days against the threshold, and an unknown creation time is not met")
    void accountAge() {
        MonetizationReadinessProperties thresholds =
                new MonetizationReadinessProperties(Duration.ofDays(30), 0L, false, false);

        var justUnder = facts(NOW.minus(Duration.ofDays(30)).plusSeconds(1), 0);
        Check under = byKey(MonetizationReadinessRules.evaluate(justUnder, thresholds, NOW)).get("ACCOUNT_AGE");
        assertThat(under.status()).isEqualTo(Status.NOT_MET);
        assertThat(under.current()).isEqualTo(29L);
        assertThat(under.threshold()).isEqualTo(30L);

        var exactly = facts(NOW.minus(Duration.ofDays(30)), 0);
        assertThat(byKey(MonetizationReadinessRules.evaluate(exactly, thresholds, NOW)).get("ACCOUNT_AGE").status())
                .isEqualTo(Status.MET);

        Check unknown = byKey(MonetizationReadinessRules.evaluate(facts(null, 0), thresholds, NOW))
                .get("ACCOUNT_AGE");
        assertThat(unknown.status()).isEqualTo(Status.NOT_MET);
        assertThat(unknown.current()).isNull();
    }

    @Test
    @DisplayName("followers are compared inclusively against the configured minimum")
    void followers() {
        MonetizationReadinessProperties thresholds =
                new MonetizationReadinessProperties(Duration.ZERO, 250L, false, false);

        assertThat(byKey(MonetizationReadinessRules.evaluate(facts(NOW, 249), thresholds, NOW))
                .get("FOLLOWERS").status()).isEqualTo(Status.NOT_MET);
        Check met = byKey(MonetizationReadinessRules.evaluate(facts(NOW, 250), thresholds, NOW)).get("FOLLOWERS");
        assertThat(met.status()).isEqualTo(Status.MET);
        assertThat(met.current()).isEqualTo(250L);
        assertThat(met.threshold()).isEqualTo(250L);
    }

    @Test
    @DisplayName("any active strike weight is not good standing, and blocks readiness")
    void standing() {
        var struck = new MonetizationReadinessRules.Facts(true, NOW.minus(Duration.ofDays(400)), 5_000,
                true, true, true, 0.25);
        MonetizationReadiness result = MonetizationReadinessRules.evaluate(struck, DEFAULTS, NOW);

        assertThat(byKey(result).get("GOOD_STANDING").status()).isEqualTo(Status.NOT_MET);
        assertThat(result.ready()).isFalse();
    }

    @Test
    @DisplayName("a personal account is not ready however good the rest is")
    void professionalAccount() {
        var personal = new MonetizationReadinessRules.Facts(false, NOW.minus(Duration.ofDays(400)), 5_000,
                true, true, true, 0.0);
        MonetizationReadiness result = MonetizationReadinessRules.evaluate(personal, DEFAULTS, NOW);

        assertThat(byKey(result).get("PROFESSIONAL_ACCOUNT").status()).isEqualTo(Status.NOT_MET);
        assertThat(result.ready()).isFalse();
    }

    @Test
    @DisplayName("phone and second factor are required or optional by configuration, and always evaluated")
    void optionalChecks() {
        var noPhoneNoMfa = new MonetizationReadinessRules.Facts(true, NOW.minus(Duration.ofDays(400)), 5_000,
                true, false, false, 0.0);

        MonetizationReadiness strict = MonetizationReadinessRules.evaluate(noPhoneNoMfa, DEFAULTS, NOW);
        assertThat(strict.ready()).isFalse();

        MonetizationReadinessProperties relaxed =
                new MonetizationReadinessProperties(Duration.ofDays(30), 1_000L, false, false);
        MonetizationReadiness lenient = MonetizationReadinessRules.evaluate(noPhoneNoMfa, relaxed, NOW);
        assertThat(lenient.ready()).isTrue();
        Check phone = byKey(lenient).get("VERIFIED_PHONE");
        assertThat(phone.status()).isEqualTo(Status.NOT_MET);
        assertThat(phone.required()).isFalse();
        assertThat(byKey(lenient).get("SECOND_FACTOR").required()).isFalse();
    }

    @Test
    @DisplayName("an unverified email is required and blocks readiness")
    void email() {
        var noEmail = new MonetizationReadinessRules.Facts(true, NOW.minus(Duration.ofDays(400)), 5_000,
                false, true, true, 0.0);
        MonetizationReadiness result = MonetizationReadinessRules.evaluate(noEmail, DEFAULTS, NOW);
        assertThat(byKey(result).get("VERIFIED_EMAIL").status()).isEqualTo(Status.NOT_MET);
        assertThat(result.ready()).isFalse();
    }

    @Test
    @DisplayName("community guidelines are reported as not tracked and never decide readiness")
    void guidelines() {
        Check guidelines = byKey(MonetizationReadinessRules.evaluate(ready(), DEFAULTS, NOW))
                .get("COMMUNITY_GUIDELINES");
        assertThat(guidelines.status()).isEqualTo(Status.NOT_TRACKED);
        assertThat(guidelines.required()).isFalse();
    }

    private static MonetizationReadinessRules.Facts facts(Instant createdAt, long followers) {
        return new MonetizationReadinessRules.Facts(true, createdAt, followers, true, true, true, 0.0);
    }
}
