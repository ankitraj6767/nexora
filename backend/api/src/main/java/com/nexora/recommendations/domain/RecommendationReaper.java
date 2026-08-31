package com.nexora.recommendations.domain;

import com.nexora.recommendations.infrastructure.CandidateRepository;
import com.nexora.recommendations.infrastructure.ImpressionRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;

/**
 * Drops expired candidates and old impressions.
 *
 * <h2>Dismissals are never reaped</h2>
 * {@link ImpressionRepository#deleteOldNonDismissals} excludes them, and that exclusion is the load-bearing part of
 * this class. A dismissal is not telemetry — it is the suppression that makes "not interested" a control rather than
 * an animation. Reaping one would bring a rejected suggestion back, which is the single most common complaint about
 * recommendation surfaces and would be caused here rather than by the recommender.
 *
 * <p>The cost is a table that grows with the number of dismissals a person makes, forever. That is bounded in
 * practice by how much anybody dismisses, and the row is three ids and a timestamp. Trading unbounded growth of a
 * small table for a control that actually works is the right way round.
 */
@Component
public class RecommendationReaper {

    private static final Logger log = LoggerFactory.getLogger(RecommendationReaper.class);

    /** How long a shown-or-accepted impression is kept. Long enough to compute a weekly quality report from. */
    private static final Duration IMPRESSION_RETENTION = Duration.ofDays(60);

    /** Rows deleted per pass, per table. */
    private static final int BATCH = 5_000;

    private final CandidateRepository candidates;
    private final ImpressionRepository impressions;
    private final Clock clock;

    public RecommendationReaper(CandidateRepository candidates,
                                ImpressionRepository impressions,
                                Clock clock) {
        this.candidates = candidates;
        this.impressions = impressions;
        this.clock = clock;
    }

    /**
     * One pass.
     *
     * <p>Hourly. The candidate table is the larger of the two and turns over completely every day — the shortest TTL
     * is an hour — so a nightly job would leave a day's worth of dead rows in the table the Discover surface reads
     * on every load.
     */
    @Scheduled(fixedDelayString = "${nexora.recommendations.reaper-interval:PT1H}")
    @Transactional
    public void run() {
        Instant now = clock.instant();
        try {
            int expiredCandidates = candidates.deleteExpired(now, BATCH);
            int oldImpressions = impressions.deleteOldNonDismissals(
                    now.minus(IMPRESSION_RETENTION), BATCH);
            if (expiredCandidates > 0 || oldImpressions > 0) {
                log.info("Recommendation reaper removed {} expired candidate(s) and {} old impression(s)",
                        expiredCandidates, oldImpressions);
            }
            if (expiredCandidates >= BATCH) {
                // A full batch means there is more. Said out loud, because a reaper that never catches up looks
                // identical to one with nothing to do.
                log.info("Recommendation candidate backlog exceeds one batch; the next pass will continue");
            }
        } catch (RuntimeException e) {
            log.warn("Recommendation reaper pass failed: {}", e.toString());
        }
    }
}
