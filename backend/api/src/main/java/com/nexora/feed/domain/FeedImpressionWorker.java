package com.nexora.feed.domain;

import com.nexora.posts.api.PostImpressionSink;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Counts newly recorded impression markers into {@code posts_post.impression_count}.
 *
 * <h2>Direction</h2>
 * {@code feed} owns {@code feed_seen_marker} and already depends on {@code posts}, so this worker reads feed's own
 * table and pushes totals through {@link PostImpressionSink}. {@code posts} never reads the markers, which is what
 * keeps the module graph acyclic.
 *
 * <h2>Exactly once, by construction</h2>
 * One pass is one transaction that
 * <ol>
 *   <li>locks the watermark row ({@code FOR UPDATE SKIP LOCKED}, so a second instance skips rather than waits),</li>
 *   <li>reads the markers with {@code watermark < seen_at <= windowEnd},</li>
 *   <li>applies their increments through the sink, which joins this transaction, and</li>
 *   <li>moves the watermark to {@code windowEnd}.</li>
 * </ol>
 * The increments and the watermark commit together or not at all, so a crash at any point re-reads the same window
 * on the next pass and never counts a marker twice. Deduplication of viewer × post is the marker table's primary
 * key: a re-report inserts nothing, so it is never seen here.
 *
 * <h2>Why the watermark is a timestamp alone</h2>
 * A keyset over {@code (seen_at, user_id, post_id)} would let a batch stop mid-timestamp, but the cursor row would
 * then hold which viewer saw which post — outliving the marker's seven-day retention. Instead {@code windowEnd} is
 * a whole {@code seen_at} value and every marker sharing it is included, so the batch may run slightly over
 * {@code batchSize} and the cursor stores nothing about anybody.
 *
 * <h2>What is not counted</h2>
 * Markers are only counted once they are {@code settleLag} old (see {@link FeedImpressionProperties#settleLag}).
 * A marker that expires (seven days) before a pass reaches it — the worker off for a week — is lost, an undercount
 * and never an overcount.
 *
 * <h2>Surfaces other than the feed</h2>
 * Every writer of {@code feed_seen_marker} is counted, because the worker reads the table rather than hooking a
 * call site. Today the only writer is {@code POST /feed/impressions}; stories and short video record their own
 * views in their own tables ({@code stories_view}, watch events) and those are not post impressions.
 */
@Component
@ConditionalOnProperty(name = "nexora.feed.impressions.enabled", havingValue = "true", matchIfMissing = true)
@EnableConfigurationProperties(FeedImpressionProperties.class)
public class FeedImpressionWorker {

    private static final Logger log = LoggerFactory.getLogger(FeedImpressionWorker.class);

    /** The cursor row's name in {@code feed_impression_cursor}. */
    public static final String CURSOR = "post-impressions";

    /**
     * The worker's view of its own table, so the pass logic can be tested without a database.
     * {@code feed.infrastructure.ImpressionCursorStore} is the implementation.
     */
    public interface Ledger {

        /** The watermark, row-locked for the transaction; empty when another instance holds it. */
        Optional<Instant> lockCursor(String name);

        /**
         * Where this batch ends: the {@code batchSize}-th marker's {@code seen_at} after {@code after}, or the newest
         * one before {@code upper} when there are fewer. Empty when there is nothing to count.
         */
        Optional<Instant> windowEnd(Instant after, Instant upper, int batchSize);

        /** Every marker with {@code after < seen_at <= through}. */
        List<Marker> markersIn(Instant after, Instant through);

        void advance(String name, Instant to);
    }

    /** One (viewer, post) marker. Held only for the length of a pass. */
    public record Marker(UUID viewerId, UUID postId) {
    }

    private final Ledger ledger;
    private final PostImpressionSink sink;
    private final FeedImpressionProperties properties;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public FeedImpressionWorker(Ledger ledger,
                                PostImpressionSink sink,
                                FeedImpressionProperties properties,
                                PlatformTransactionManager transactions,
                                Clock clock,
                                ObjectProvider<MeterRegistry> meters) {
        this.ledger = ledger;
        this.sink = sink;
        this.properties = properties;
        this.clock = clock;
        this.meters = meters;
        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /** One scheduled run: up to {@code maxPasses} batches, each its own transaction. Never throws. */
    @Scheduled(fixedDelayString = "${nexora.feed.impressions.interval-ms:60000}",
            initialDelayString = "${nexora.feed.impressions.initial-delay-ms:45000}")
    public void countImpressions() {
        try {
            long total = 0;
            for (int pass = 0; pass < properties.maxPasses(); pass++) {
                long counted = runPass();
                if (counted < 0) {
                    break;
                }
                total += counted;
            }
            if (total > 0) {
                log.debug("Counted {} post impression(s)", total);
            }
        } catch (RuntimeException e) {
            log.error("Post impression pass failed; the watermark did not move and the window will be retried", e);
            count("nexora.feed.impressions.passes", "failed", 1);
        }
    }

    /**
     * One batch in one transaction.
     *
     * @return impressions applied, or {@code -1} when there was nothing to do (or another instance holds the cursor)
     */
    long runPass() {
        Long result = transaction.execute(status -> {
            Optional<Instant> cursor = ledger.lockCursor(CURSOR);
            if (cursor.isEmpty()) {
                return -1L;
            }
            Instant upper = clock.instant().minus(properties.settleLag());
            Optional<Instant> end = ledger.windowEnd(cursor.get(), upper, properties.batchSize());
            if (end.isEmpty() || !end.get().isAfter(cursor.get())) {
                return -1L;
            }
            List<Marker> markers = ledger.markersIn(cursor.get(), end.get());
            List<PostImpressionSink.Impressions> batch = aggregate(markers);
            PostImpressionSink.Applied applied = batch.isEmpty()
                    ? PostImpressionSink.Applied.NONE
                    : sink.record(batch);
            ledger.advance(CURSOR, end.get());
            count("nexora.feed.impressions.counted", "counted", applied.impressions());
            count("nexora.feed.impressions.counted", "ignored", applied.ignored());
            return applied.impressions();
        });
        return result == null ? -1 : result;
    }

    /**
     * Groups markers by post, with distinct viewers per post. Pure. Package-private for the test.
     *
     * <p>Markers are already unique per (viewer, post) — the table's primary key — so the per-post set only guards
     * a ledger implementation that returned duplicates.
     */
    static List<PostImpressionSink.Impressions> aggregate(List<Marker> markers) {
        Map<UUID, Set<UUID>> byPost = new LinkedHashMap<>();
        for (Marker marker : markers) {
            if (marker == null || marker.postId() == null || marker.viewerId() == null) {
                continue;
            }
            byPost.computeIfAbsent(marker.postId(), id -> new LinkedHashSet<>()).add(marker.viewerId());
        }
        List<PostImpressionSink.Impressions> batch = new ArrayList<>(byPost.size());
        byPost.forEach((postId, viewers) -> batch.add(new PostImpressionSink.Impressions(postId, List.copyOf(viewers))));
        return batch;
    }

    private void count(String metric, String outcome, long amount) {
        if (amount <= 0) {
            return;
        }
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter(metric, "outcome", outcome).increment(amount);
        }
    }
}
