package com.nexora.shortvideo.domain;

import com.nexora.shortvideo.infrastructure.WatchEventRepository;
import com.nexora.shortvideo.infrastructure.WatchProgressRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;

/**
 * Drops watch telemetry past its retention horizon.
 *
 * <h2>Why this exists before anything reads the table</h2>
 * {@code shortvideo_watch_event} is the highest-volume table in the product and nothing consumes it yet — there
 * is no recommendation model. A table that only grows, that nothing reads, and that has no deletion path is how a
 * database's size comes to be decided by a feature nobody built. The reaper is written now so the retention
 * decision is made deliberately rather than discovered from a disk alert.
 *
 * <p>Retention is 90 days for events and 180 for resume points, and the asymmetry is the interesting part. An
 * event's value is as training data, which needs volume and recency rather than history — a watch from last year
 * describes a catalogue that no longer exists. A resume point's value is to one person on one video, and somebody
 * returning to a half-watched video after four months is exactly the case the feature is for.
 *
 * <h2>Bounded per pass, deliberately</h2>
 * {@link WatchEventRepository#deleteOlderThan} deletes at most {@link #EVENT_BATCH} rows. An unbounded delete on
 * this table is the single statement in the codebase most likely to hold a lock long enough to matter, and a
 * backlog draining over several passes costs nothing — nothing is waiting on it.
 */
@Component
public class WatchTelemetryReaper {

    private static final Logger log = LoggerFactory.getLogger(WatchTelemetryReaper.class);

    /** How long raw watch events are kept. */
    private static final Duration EVENT_RETENTION = Duration.ofDays(90);

    /** How long a resume point is kept. Longer than the events — see the class comment. */
    private static final Duration PROGRESS_RETENTION = Duration.ofDays(180);

    /** Rows deleted per pass. */
    private static final int EVENT_BATCH = 5_000;

    private final WatchEventRepository events;
    private final WatchProgressRepository progress;
    private final Clock clock;

    public WatchTelemetryReaper(WatchEventRepository events,
                                WatchProgressRepository progress,
                                Clock clock) {
        this.events = events;
        this.progress = progress;
        this.clock = clock;
    }

    /**
     * One pass.
     *
     * <p>Hourly rather than nightly. A nightly job deletes a day's accumulation in one burst, which on this
     * table is a large enough write volume to be visible in latency; hourly keeps each pass small. It is also
     * cheap when there is nothing to do — one index-only scan that finds no rows.
     */
    @Scheduled(fixedDelayString = "${nexora.shortvideo.reaper-interval:PT1H}")
    @Transactional
    public void run() {
        Instant now = clock.instant();
        try {
            int removedEvents = events.deleteOlderThan(now.minus(EVENT_RETENTION), EVENT_BATCH);
            int removedProgress = progress.deleteOlderThan(now.minus(PROGRESS_RETENTION));
            if (removedEvents > 0 || removedProgress > 0) {
                log.info("Watch telemetry reaper removed {} event(s) and {} resume point(s)",
                        removedEvents, removedProgress);
            }
            if (removedEvents >= EVENT_BATCH) {
                // The batch was full, so there is more. Said out loud because a reaper that silently never
                // catches up looks identical to one that has nothing to do.
                log.info("Watch telemetry backlog exceeds one batch; the next pass will continue");
            }
        } catch (RuntimeException e) {
            log.warn("Watch telemetry reaper pass failed: {}", e.toString());
        }
    }
}
