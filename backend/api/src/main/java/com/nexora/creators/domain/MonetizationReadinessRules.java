package com.nexora.creators.domain;

import com.nexora.creators.api.MonetizationReadiness;
import com.nexora.creators.api.MonetizationReadiness.Check;
import com.nexora.creators.api.MonetizationReadiness.Status;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * The readiness checklist as a pure function of account facts and thresholds, so every rule is testable without a
 * database or a Spring context.
 *
 * <h2>What each check means</h2>
 * <ul>
 *   <li>{@code PROFESSIONAL_ACCOUNT} — the account holds the creator or business role (the one that unlocks creator
 *       insights). Required.</li>
 *   <li>{@code ACCOUNT_AGE} — whole days since the account was created, against the minimum. Required. An account
 *       whose creation time is unknown is {@code NOT_MET} rather than assumed old enough.</li>
 *   <li>{@code FOLLOWERS} — followers of the account itself, against the minimum. Required. Page followers are not
 *       added in: a page is a separate audience with its own programme questions.</li>
 *   <li>{@code VERIFIED_EMAIL} — a verified email address. Required.</li>
 *   <li>{@code VERIFIED_PHONE}, {@code SECOND_FACTOR} — required or optional per configuration. An optional check is
 *       still evaluated and shown; it just does not decide {@code ready}.</li>
 *   <li>{@code GOOD_STANDING} — no active strike weight. Required. Strikes decay to zero at expiry, so this becomes
 *       {@code MET} again on its own; an appeal that expunges a strike clears it immediately.</li>
 *   <li>{@code COMMUNITY_GUIDELINES} — {@code NOT_TRACKED} and never required: the platform records no
 *       acknowledgement of the guidelines, and a checkbox that stored nothing would be a claim this cannot back.</li>
 * </ul>
 */
public final class MonetizationReadinessRules {

    private MonetizationReadinessRules() {
    }

    /**
     * The facts about one account.
     *
     * @param createdAt          null when unknown
     * @param activeStrikeWeight decayed total of active strikes; zero is a clean record
     */
    public record Facts(
            boolean professionalAccount,
            Instant createdAt,
            long followers,
            boolean verifiedEmail,
            boolean verifiedPhone,
            boolean secondFactor,
            double activeStrikeWeight
    ) {
    }

    public static MonetizationReadiness evaluate(Facts facts, MonetizationReadinessProperties thresholds,
                                                 Instant now) {
        List<Check> checks = new ArrayList<>(8);

        checks.add(flag("PROFESSIONAL_ACCOUNT", facts.professionalAccount(), true));

        long minDays = thresholds.minAccountAge().toDays();
        Long ageDays = facts.createdAt() == null || facts.createdAt().isAfter(now)
                ? null
                : Duration.between(facts.createdAt(), now).toDays();
        checks.add(new Check("ACCOUNT_AGE",
                ageDays != null && ageDays >= minDays ? Status.MET : Status.NOT_MET,
                true, ageDays, minDays));

        long followers = Math.max(0, facts.followers());
        checks.add(new Check("FOLLOWERS",
                followers >= thresholds.minFollowers() ? Status.MET : Status.NOT_MET,
                true, followers, thresholds.minFollowers()));

        checks.add(flag("VERIFIED_EMAIL", facts.verifiedEmail(), true));
        checks.add(flag("VERIFIED_PHONE", facts.verifiedPhone(), thresholds.requireVerifiedPhone()));
        checks.add(flag("SECOND_FACTOR", facts.secondFactor(), thresholds.requireSecondFactor()));
        checks.add(flag("GOOD_STANDING", facts.activeStrikeWeight() <= 0.0, true));
        checks.add(new Check("COMMUNITY_GUIDELINES", Status.NOT_TRACKED, false, null, null));

        boolean ready = checks.stream()
                .filter(Check::required)
                .allMatch(check -> check.status() == Status.MET);
        // `available` is a constant false: there is no programme. See MonetizationReadiness.
        return new MonetizationReadiness(false, ready, List.copyOf(checks), now);
    }

    private static Check flag(String key, boolean met, boolean required) {
        return new Check(key, met ? Status.MET : Status.NOT_MET, required, null, null);
    }
}
