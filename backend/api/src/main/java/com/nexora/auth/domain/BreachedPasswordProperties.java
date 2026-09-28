package com.nexora.auth.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * The Pwned Passwords range check. See {@link BreachedPasswordCheck}.
 *
 * @param enabled      off in local and test, where nothing may reach the network
 * @param rangeUrl     the k-anonymity range endpoint; the 5-character prefix is appended
 * @param timeout      for the whole exchange; defaults to 2s and is capped at 5s, because it sits on sign-up
 * @param minimumCount breach occurrences at which a password is refused; defaults to 1
 */
@ConfigurationProperties(prefix = "nexora.auth.breached-password")
public record BreachedPasswordProperties(boolean enabled, String rangeUrl, Duration timeout, int minimumCount) {

    static final String DEFAULT_RANGE_URL = "https://api.pwnedpasswords.com/range/";

    public BreachedPasswordProperties {
        rangeUrl = rangeUrl == null || rangeUrl.isBlank() ? DEFAULT_RANGE_URL : rangeUrl.strip();
        if (timeout == null || timeout.isZero() || timeout.isNegative()) {
            timeout = Duration.ofSeconds(2);
        } else if (timeout.compareTo(Duration.ofSeconds(5)) > 0) {
            timeout = Duration.ofSeconds(5);
        }
        minimumCount = Math.max(1, minimumCount);
    }
}
