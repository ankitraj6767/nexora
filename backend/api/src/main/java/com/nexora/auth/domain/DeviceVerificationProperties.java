package com.nexora.auth.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * {@code nexora.auth.device-verification.*}: when a password sign-in from an unrecognised device must be confirmed
 * with a code sent to the account's verified contact.
 *
 * @param enabled       master switch. Off means no challenge for anybody, staff included
 * @param riskThreshold a non-staff account is challenged on an unrecognised device when its computed risk score
 *                      (0..100) is at or above this. {@code 0} challenges every account on every new device;
 *                      {@code 101} never challenges a non-staff account. Staff are always challenged
 * @param codeTtl       how long a code is valid
 * @param maxAttempts   wrong codes a ticket survives
 * @param maxResends    re-sends one ticket allows
 */
@ConfigurationProperties(prefix = "nexora.auth.device-verification")
public record DeviceVerificationProperties(boolean enabled, int riskThreshold, Duration codeTtl, int maxAttempts,
                                           int maxResends) {

    public DeviceVerificationProperties {
        riskThreshold = Math.clamp(riskThreshold, 0, 101);
        codeTtl = codeTtl == null || codeTtl.isNegative() || codeTtl.isZero() ? Duration.ofMinutes(10)
                : codeTtl.compareTo(Duration.ofMinutes(30)) > 0 ? Duration.ofMinutes(30) : codeTtl;
        maxAttempts = maxAttempts <= 0 ? 5 : Math.min(maxAttempts, 10);
        maxResends = maxResends < 0 ? 3 : Math.min(maxResends, 5);
    }
}
