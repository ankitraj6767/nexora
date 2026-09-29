package com.nexora.creators.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * The monetization readiness thresholds: {@code nexora.creators.monetization.*}.
 *
 * <p>Configuration, not policy. No monetization programme exists and these numbers commit nobody to anything; they
 * are what the checklist measures an account against so a creator can see where they stand. Defaults are applied
 * here rather than only in YAML so a test, or a profile that omits the block, still gets a sensible checklist.
 *
 * @param minAccountAge         how old the account must be. Default thirty days
 * @param minFollowers          followers of the account itself (not its pages). Default 1,000
 * @param requireVerifiedPhone  whether a verified phone number is required rather than shown as optional
 * @param requireSecondFactor   whether a passkey or authenticator app is required rather than shown as optional
 */
@ConfigurationProperties(prefix = "nexora.creators.monetization")
public record MonetizationReadinessProperties(
        Duration minAccountAge,
        Long minFollowers,
        Boolean requireVerifiedPhone,
        Boolean requireSecondFactor
) {
    public MonetizationReadinessProperties {
        minAccountAge = minAccountAge == null || minAccountAge.isNegative() ? Duration.ofDays(30) : minAccountAge;
        minFollowers = minFollowers == null || minFollowers < 0 ? 1_000L : minFollowers;
        requireVerifiedPhone = requireVerifiedPhone == null || requireVerifiedPhone;
        requireSecondFactor = requireSecondFactor == null || requireSecondFactor;
    }

    /** The defaults, for tests and for a profile that sets nothing. */
    public static MonetizationReadinessProperties defaults() {
        return new MonetizationReadinessProperties(null, null, null, null);
    }
}
