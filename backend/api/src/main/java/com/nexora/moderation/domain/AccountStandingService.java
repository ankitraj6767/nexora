package com.nexora.moderation.domain;

import com.nexora.moderation.api.AccountStanding;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.moderation.infrastructure.StrikeRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/** {@link AccountStanding} over strikes and decisions. */
@Service
public class AccountStandingService implements AccountStanding {

    private static final Duration UPHELD_WINDOW = Duration.ofDays(90);

    private final StrikeRepository strikes;
    private final DecisionRepository decisions;
    private final Clock clock;

    public AccountStandingService(StrikeRepository strikes, DecisionRepository decisions, Clock clock) {
        this.strikes = strikes;
        this.decisions = decisions;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public Standing standingOf(UUID userId) {
        Instant now = clock.instant();
        double weight = strikes.findActiveFor(userId).stream()
                .mapToDouble(strike -> strike.effectiveWeightAt(now))
                .sum();
        long upheld = decisions.countUpheldAgainstSince(userId, now.minus(UPHELD_WINDOW));
        return new Standing(weight, (int) Math.min(Integer.MAX_VALUE, upheld));
    }
}
