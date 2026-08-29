package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.SeenMarkerRepository;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.config.NexoraProperties;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The two sweeps the feed needs to run unattended.
 *
 * <h2>This class is the one {@code V1006} already claimed existed</h2>
 * The migration comment on {@code feed_timeline_entry} says "Pruned to 800 entries per user by
 * TimelinePruneWorker". There was no such class. {@code TimelineEntryRepository.pruneToNewest} was written,
 * indexed for, documented — and called by nothing, so every timeline grew without bound while the schema
 * asserted otherwise. That is the worst kind of documentation defect: it describes a control convincingly
 * enough that nobody checks.
 *
 * <h2>Neither sweep changes an answer</h2>
 * Same property as {@code ModerationMaintenanceWorker}, and worth stating for the same reason:
 *
 * <ul>
 *   <li><b>Pruning</b> removes timeline entries nobody will scroll to. A viewer's page is built from the newest
 *       entries and bounded by the over-fetch factor, so an unpruned timeline serves identical pages — it just
 *       costs an index that grows forever. A worker that has been down for a week leaves a larger table, not a
 *       wrong feed.</li>
 *   <li><b>Expiring seen markers</b> removes impression records past their retention. The ranker reads only the
 *       markers matching the current candidate set, so an expired marker that is still present makes one post
 *       rank slightly lower than it should. Here the reaper is doing something that matters beyond tidiness,
 *       though: the retention <em>is</em> the privacy control, and a marker that outlives it is a record of what
 *       somebody looked at that we said we would not keep.</li>
 * </ul>
 *
 * <p>So the second sweep is the one to watch. It is counted, and a failure is logged at error rather than
 * swallowed.
 *
 * <h2>Deleted posts are no longer this worker's problem</h2>
 * They used to be, and the note that stood here said so: {@code TimelineEntryRepository.deleteByPost} had no
 * caller because {@code posts} published only {@code PostCreated}, so a deleted post left timeline rows behind
 * until pruning reached them. {@code posts} now publishes {@code PostDeleted} and {@link FeedPurgeHandler}
 * consumes it, which removes the rows at the moment of deletion instead of eventually.
 *
 * <p>The alternative considered and rejected was a sweep here that joined two tables looking for orphans. An
 * event the delete path already knows how to raise beats a scan that has to rediscover it, and the scan would
 * have been a second source of truth for the same fact.
 */
@Component
@ConditionalOnProperty(name = "nexora.feed.maintenance.enabled", matchIfMissing = true)
public class FeedMaintenanceWorker {

    private static final Logger log = LoggerFactory.getLogger(FeedMaintenanceWorker.class);

    /**
     * How many viewers to prune, and how many markers to delete, in one pass.
     *
     * <p>Bounded so a pass is a short transaction. An unbounded delete on {@code feed_seen_marker} would hold
     * locks on the feed's hottest write path — the reaper that takes the product down while tidying up after it.
     */
    private static final int BATCH = 200;

    private final TimelineEntryRepository timeline;
    private final SeenMarkerRepository seenMarkers;
    private final TransactionTemplate transaction;
    private final NexoraProperties.Feed config;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public FeedMaintenanceWorker(TimelineEntryRepository timeline,
                                 SeenMarkerRepository seenMarkers,
                                 PlatformTransactionManager transactions,
                                 NexoraProperties properties,
                                 Clock clock,
                                 ObjectProvider<MeterRegistry> meters) {
        this.timeline = timeline;
        this.seenMarkers = seenMarkers;
        this.config = properties.feed();
        this.clock = clock;
        this.meters = meters;

        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * Prunes over-long timelines to {@code nexora.feed.timeline-max-entries-per-user}.
     *
     * <p>Every fifteen minutes. Not urgent — nothing is wrong while a timeline is long — and not rare either,
     * because the cost of falling behind is an index that has to be rebuilt rather than a delete that has to be
     * run.
     */
    @Scheduled(fixedDelayString = "${nexora.feed.maintenance.prune-interval-ms:900000}",
            initialDelayString = "${nexora.feed.maintenance.initial-delay-ms:60000}")
    public void pruneTimelines() {
        try {
            int keep = config.timelineMaxEntriesPerUser();
            List<UUID> over = timeline.findUsersOverCap(keep, BATCH);
            if (over.isEmpty()) {
                return;
            }

            int removed = 0;
            for (UUID userId : over) {
                // One transaction per viewer, not one for the batch. A viewer with a pathological timeline
                // should not roll back the pruning of the other 199, and each delete is small.
                Integer pruned = transaction.execute(status -> timeline.pruneToNewest(userId, keep));
                removed += pruned == null ? 0 : pruned;
            }

            log.info("Pruned {} timeline entr(ies) across {} viewer(s) to the newest {}",
                    removed, over.size(), keep);
            count("nexora.feed.timeline.pruned", removed);
        } catch (RuntimeException e) {
            // Never let the scheduler thread die. A dead reaper is silent, and its symptom is a table that
            // grows for months before anybody connects the two.
            log.error("Timeline prune pass failed", e);
        }
    }

    /**
     * Deletes impression markers past their retention window.
     *
     * <p>Every five minutes, and more often than pruning on purpose: this one enforces a stated privacy
     * property rather than tidying. {@code feed_seen_marker} is a record of what somebody looked at, and
     * {@code nexora.feed.seen-marker-retention} is the promise about how long it is kept.
     *
     * <p>Loops in bounded batches until a pass finds nothing, capped, so a backlog is cleared over several
     * passes rather than in one long transaction.
     */
    @Scheduled(fixedDelayString = "${nexora.feed.maintenance.seen-interval-ms:300000}",
            initialDelayString = "${nexora.feed.maintenance.initial-delay-ms:60000}")
    public void expireSeenMarkers() {
        try {
            Instant cutoff = clock.instant().minus(config.seenMarkerRetention());

            int deleted = 0;
            for (int pass = 0; pass < MAX_PASSES; pass++) {
                Integer batch = transaction.execute(status -> seenMarkers.deleteOlderThan(cutoff, BATCH));
                int removed = batch == null ? 0 : batch;
                deleted += removed;
                if (removed < BATCH) {
                    break;
                }
            }

            if (deleted > 0) {
                log.info("Expired {} seen marker(s) older than {}", deleted, cutoff);
                count("nexora.feed.seen-markers.expired", deleted);
            }
        } catch (RuntimeException e) {
            log.error("Seen-marker expiry pass failed", e);
        }
    }

    /**
     * How many batches one expiry pass may take.
     *
     * <p>Ten, so a single pass deletes at most two thousand markers and then yields. The bound exists because
     * an unbounded loop here would, on first deployment against a large backlog, run for as long as the backlog
     * takes — inside a scheduled method whose next run is waiting on it.
     */
    private static final int MAX_PASSES = 10;

    private void count(String metric, int amount) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter(metric).increment(amount);
        }
    }
}
