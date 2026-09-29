package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.FeedExperimentStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.LongAdder;

/**
 * Records which ranking variant served each home page, and the per-variant counts the guardrail compares.
 *
 * <h2>Two records, both cheap</h2>
 * <ul>
 *   <li>A Micrometer counter per page served, tagged by variant — for dashboards, and bounded (two tag values).</li>
 *   <li>In-memory {@link LongAdder}s per (UTC day, variant), flushed every {@code flushInterval} as additive upserts
 *       into {@code feed_experiment_daily}. A feed request touches no row: incrementing a shared daily row per page
 *       would put every home-feed read in the country behind two row locks.</li>
 * </ul>
 * Nothing recorded carries a user id or a post id.
 *
 * <h2>What it costs to lose</h2>
 * A process that dies loses at most one flush interval of counts from that instance. That shifts a rate by a
 * rounding error and never double counts: a failed flush is added back to the accumulator and retried whole, inside
 * one transaction, so a partial write cannot be retried on top of itself.
 *
 * <p>Every method is safe to call from the request path: none throws.
 */
@Component
public class FeedExperimentRecorder {

    private static final Logger log = LoggerFactory.getLogger(FeedExperimentRecorder.class);

    private final FeedExperimentStore store;
    private final RankingVariantSelector selector;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    private final Map<Key, Counters> counters = new ConcurrentHashMap<>();

    public FeedExperimentRecorder(FeedExperimentStore store,
                                  RankingVariantSelector selector,
                                  PlatformTransactionManager transactions,
                                  Clock clock,
                                  ObjectProvider<MeterRegistry> meters) {
        this.store = store;
        this.selector = selector;
        this.clock = clock;
        this.meters = meters;
        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    // ------------------------------------------------------------------ the request path

    /** A home page was served by {@code variant} with {@code items} posts on it. */
    public void pageServed(RankingVariant variant, int items) {
        if (!selector.experimentEnabled() || variant == null) {
            return;
        }
        try {
            Counters c = countersFor(variant);
            c.pages.increment();
            c.items.add(Math.max(0, items));
            MeterRegistry registry = meters.getIfAvailable();
            if (registry != null) {
                registry.counter("nexora.feed.ranking.pages", "variant", variant.name()).increment();
            }
        } catch (RuntimeException e) {
            log.debug("Could not record a served page: {}", e.getMessage());
        }
    }

    /** {@code count} new impressions reported by a viewer bucketed into {@code variant}. */
    public void impressions(RankingVariant variant, int count) {
        if (!selector.experimentEnabled() || variant == null || count <= 0) {
            return;
        }
        try {
            countersFor(variant).impressions.add(count);
        } catch (RuntimeException e) {
            log.debug("Could not record impressions: {}", e.getMessage());
        }
    }

    /** One negative signal from a viewer bucketed into {@code variant}. {@code HIDE_TOPIC} is never recorded. */
    public void negativeSignal(RankingVariant variant, NegativeSignalEntity.Signal signal) {
        if (!selector.experimentEnabled() || variant == null || signal == null) {
            return;
        }
        try {
            Counters c = countersFor(variant);
            switch (signal) {
                case HIDE_POST -> c.hidePost.increment();
                case HIDE_AUTHOR -> c.hideAuthor.increment();
                case NOT_INTERESTED -> c.notInterested.increment();
                default -> {
                    // HIDE_TOPIC is refused before it is recorded; nothing to count.
                }
            }
        } catch (RuntimeException e) {
            log.debug("Could not record a negative signal: {}", e.getMessage());
        }
    }

    /**
     * Discover's recommended-posts pipeline failed and the page was served from the velocity window instead. Counted
     * as {@code nexora.feed.discover.fallback} so a pipeline that is failing on every page is visible, not silent.
     */
    public void discoverFallback() {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora.feed.discover.fallback").increment();
        }
    }

    /** A ranking fallback happened; counted so an operator can see the treatment path failing. */
    public void fallback(RankingVariant from, String to) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora.feed.ranking.fallback", "from", from == null ? "none" : from.name(),
                    "to", to).increment();
        }
    }

    // ------------------------------------------------------------------ flushing

    /** Writes accumulated counts. Never throws; a failed flush is restored and retried next time. */
    @Scheduled(fixedDelayString = "${nexora.feed.personalisation.flush-interval-ms:30000}",
            initialDelayString = "${nexora.feed.personalisation.flush-initial-delay-ms:30000}")
    public void flush() {
        List<Delta> deltas = drain();
        if (deltas.isEmpty()) {
            return;
        }
        try {
            transaction.executeWithoutResult(status -> store.add(deltas, clock.instant()));
        } catch (RuntimeException e) {
            restore(deltas);
            log.warn("Feed experiment counts could not be flushed; kept for the next pass: {}", e.getMessage());
        }
    }

    /** Takes every non-zero count out of the accumulator. Package-private for the test. */
    List<Delta> drain() {
        LocalDate today = today();
        List<Delta> deltas = new ArrayList<>();
        for (Map.Entry<Key, Counters> entry : counters.entrySet()) {
            Counters c = entry.getValue();
            Delta delta = new Delta(entry.getKey().day(), entry.getKey().variant(),
                    c.pages.sumThenReset(), c.items.sumThenReset(), c.impressions.sumThenReset(),
                    c.hidePost.sumThenReset(), c.hideAuthor.sumThenReset(), c.notInterested.sumThenReset());
            if (!delta.isEmpty()) {
                deltas.add(delta);
            }
            // Days before yesterday cannot receive new counts; drop their (now empty) accumulators.
            if (entry.getKey().day().isBefore(today.minusDays(1))) {
                counters.remove(entry.getKey(), c);
            }
        }
        return deltas;
    }

    /** Puts a failed flush back. Package-private for the test. */
    void restore(List<Delta> deltas) {
        for (Delta delta : deltas) {
            Counters c = counters.computeIfAbsent(new Key(delta.day(), delta.variant()), key -> new Counters());
            c.pages.add(delta.pages());
            c.items.add(delta.items());
            c.impressions.add(delta.impressions());
            c.hidePost.add(delta.hidePost());
            c.hideAuthor.add(delta.hideAuthor());
            c.notInterested.add(delta.notInterested());
        }
    }

    private Counters countersFor(RankingVariant variant) {
        return counters.computeIfAbsent(new Key(today(), variant), key -> new Counters());
    }

    private LocalDate today() {
        return LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
    }

    /** Counts to add to one {@code feed_experiment_daily} row. */
    public record Delta(LocalDate day, RankingVariant variant, long pages, long items, long impressions,
                        long hidePost, long hideAuthor, long notInterested) {

        public boolean isEmpty() {
            return pages == 0 && items == 0 && impressions == 0 && hidePost == 0 && hideAuthor == 0
                    && notInterested == 0;
        }
    }

    private record Key(LocalDate day, RankingVariant variant) {
    }

    private static final class Counters {
        final LongAdder pages = new LongAdder();
        final LongAdder items = new LongAdder();
        final LongAdder impressions = new LongAdder();
        final LongAdder hidePost = new LongAdder();
        final LongAdder hideAuthor = new LongAdder();
        final LongAdder notInterested = new LongAdder();
    }
}
