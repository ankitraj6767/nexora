package com.nexora.creators.api;

import java.time.Instant;
import java.util.List;

/**
 * How close the caller's account is to the requirements a monetization programme would set — computed from real
 * account facts, for the account itself. {@code GET /creators/me/monetization-readiness}.
 *
 * <h2>Monetization does not exist</h2>
 * {@code available} is always false: there are no payouts, no earnings, no revenue share and no application to
 * make. This is a checklist of facts about the account, so a creator can see what they would need, and nothing on
 * it should be read as a promise that a programme is coming or that meeting it earns anything. The thresholds are
 * configuration ({@code nexora.creators.monetization.*}), not policy anybody has committed to.
 *
 * @param available  whether a monetization programme exists. Always false
 * @param ready      every required check is {@code MET}. Informational checks do not count
 * @param checks     in display order
 */
public record MonetizationReadiness(
        boolean available,
        boolean ready,
        List<Check> checks,
        Instant evaluatedAt
) {
    /** A check's outcome. {@code NOT_TRACKED} is a requirement the platform records nothing about. */
    public enum Status { MET, NOT_MET, NOT_TRACKED }

    /**
     * @param key       stable identifier a client keys its copy on: {@code PROFESSIONAL_ACCOUNT}, {@code ACCOUNT_AGE},
     *                  {@code FOLLOWERS}, {@code VERIFIED_EMAIL}, {@code VERIFIED_PHONE}, {@code SECOND_FACTOR},
     *                  {@code GOOD_STANDING}, {@code COMMUNITY_GUIDELINES}
     * @param required  whether {@code ready} depends on it
     * @param current   the account's value for a numeric check (days old, followers); absent otherwise
     * @param threshold the configured minimum for a numeric check; absent otherwise
     */
    public record Check(String key, Status status, boolean required, Long current, Long threshold) {
    }
}
