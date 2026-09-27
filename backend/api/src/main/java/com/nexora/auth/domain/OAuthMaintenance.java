package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.OAuthAuthorizationStore;
import com.nexora.auth.infrastructure.OAuthSignupRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;

/**
 * Removes spent and expired OAuth nonces and signup tickets (V1027).
 *
 * <p>Both are short-lived by design and the signup rows hold an email address, so they are deleted an hour after
 * they expire rather than kept. The hour is only so that a failed sign-in can still be investigated the same day.
 */
@Component
public class OAuthMaintenance {

    private static final Logger log = LoggerFactory.getLogger(OAuthMaintenance.class);
    private static final Duration GRACE = Duration.ofHours(1);

    private final OAuthAuthorizationStore authorizations;
    private final OAuthSignupRepository signups;
    private final Clock clock;

    public OAuthMaintenance(OAuthAuthorizationStore authorizations, OAuthSignupRepository signups, Clock clock) {
        this.authorizations = authorizations;
        this.signups = signups;
        this.clock = clock;
    }

    @Scheduled(fixedDelayString = "${nexora.oauth.maintenance-interval:PT15M}")
    @Transactional
    public void run() {
        Instant before = clock.instant().minus(GRACE);
        try {
            int nonces = authorizations.purgeExpiredBefore(before);
            int tickets = signups.purgeExpiredBefore(before);
            if (nonces > 0 || tickets > 0) {
                log.info("OAuth maintenance removed {} nonce(s) and {} signup ticket(s)", nonces, tickets);
            }
        } catch (RuntimeException e) {
            log.warn("OAuth maintenance pass failed: {}", e.toString());
        }
    }
}
