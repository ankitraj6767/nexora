package com.nexora.identity.api;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * Handle changes: {@code nexora.identity.handle.*}.
 *
 * @param changeCooldown how long after one handle change the next is refused. Fourteen days: long enough that a
 *                       handle is a stable identity others can find and trust, short enough to fix a regretted
 *                       choice within the month
 * @param releaseHold    how long a handle somebody has just left stays unavailable to every other account. The old
 *                       handle is what every existing link and screenshot points at, which makes it the most
 *                       valuable handle there is to impersonate its previous owner with; the previous owner may
 *                       take it back during the hold
 */
@ConfigurationProperties(prefix = "nexora.identity.handle")
public record HandlePolicy(Duration changeCooldown, Duration releaseHold) {

    public HandlePolicy {
        changeCooldown = changeCooldown == null || changeCooldown.isNegative() ? Duration.ofDays(14) : changeCooldown;
        releaseHold = releaseHold == null || releaseHold.isNegative() ? Duration.ofDays(30) : releaseHold;
    }
}
