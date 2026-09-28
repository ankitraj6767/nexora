package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.ConversationOutcomeStore;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Folds closed impression outcomes into {@code feed_conversation_outcome_daily} and prunes the aggregate.
 *
 * <p>An impression's outcome is known once its 24-hour window has closed. {@link #GRACE} more is allowed for the
 * outbox to deliver a {@code CommentCreated} written just inside the window; a reply the drain delivers later than that
 * is counted as no reply, which biases the estimate down slightly rather than double-counting anything.
 *
 * <p>Each batch runs in one transaction: claim (row-locked, {@code SKIP LOCKED}), bucket, add the counts, mark
 * resolved. A crash between those rolls the whole batch back, so the aggregate is never ahead of the markers. The
 * relationship bucket is read at resolution time with one {@code SocialGraph.relationships} call per viewer in the
 * batch, off the request path.
 */
@Component
@ConditionalOnProperty(name = "nexora.feed.conversation.enabled", matchIfMissing = true)
public class FeedConversationOutcomeWorker {

    private static final Logger log = LoggerFactory.getLogger(FeedConversationOutcomeWorker.class);

    /** Extra time after the 24-hour window for outbox lag. */
    static final Duration GRACE = Duration.ofHours(1);

    /** Impressions resolved per transaction. */
    static final int BATCH = 1_000;

    /** Batches per pass, so one pass is bounded. */
    static final int MAX_BATCHES = 20;

    /** Aggregate days kept. The model reads {@link FeedConversationModel#WINDOW_DAYS}. */
    static final int RETENTION_DAYS = 90;

    private final ConversationOutcomeStore store;
    private final SocialGraph socialGraph;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public FeedConversationOutcomeWorker(ConversationOutcomeStore store,
                                         SocialGraph socialGraph,
                                         PlatformTransactionManager transactions,
                                         Clock clock,
                                         ObjectProvider<MeterRegistry> meters) {
        this.store = store;
        this.socialGraph = socialGraph;
        this.transaction = new TransactionTemplate(transactions);
        this.clock = clock;
        this.meters = meters;
    }

    @Scheduled(fixedDelayString = "${nexora.feed.conversation.resolve-interval-ms:600000}",
            initialDelayString = "${nexora.feed.conversation.initial-delay-ms:180000}")
    public void resolve() {
        try {
            int total = 0;
            for (int i = 0; i < MAX_BATCHES; i++) {
                Integer resolved = transaction.execute(status -> resolveBatch(clock.instant()));
                int n = resolved == null ? 0 : resolved;
                total += n;
                if (n < BATCH) {
                    break;
                }
            }
            if (total > 0) {
                log.info("Resolved {} impression outcome(s) into feed_conversation_outcome_daily", total);
                MeterRegistry registry = meters.getIfAvailable();
                if (registry != null) {
                    registry.counter("nexora.feed.conversation.resolved").increment(total);
                }
            }
            LocalDate today = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
            transaction.executeWithoutResult(status -> store.pruneBefore(today.minusDays(RETENTION_DAYS)));
        } catch (RuntimeException e) {
            log.error("Conversation outcome resolution failed", e);
        }
    }

    /**
     * One batch. Package-private so a test can drive it inside its own transaction.
     *
     * @return impressions resolved (counted or not)
     */
    int resolveBatch(Instant now) {
        Instant closedBefore = now.minus(ConversationOutcomeStore.OUTCOME_WINDOW).minus(GRACE);
        List<ConversationOutcomeStore.Unresolved> claimed = store.claimUnresolved(closedBefore, BATCH);
        if (claimed.isEmpty()) {
            return 0;
        }

        Map<UUID, List<ConversationOutcomeStore.Unresolved>> byViewer = new LinkedHashMap<>();
        for (ConversationOutcomeStore.Unresolved row : claimed) {
            byViewer.computeIfAbsent(row.viewerId(), key -> new ArrayList<>()).add(row);
        }

        Map<BucketDay, long[]> counts = new HashMap<>();
        byViewer.forEach((viewerId, rows) -> {
            Set<UUID> authors = new LinkedHashSet<>();
            for (ConversationOutcomeStore.Unresolved row : rows) {
                if (row.authorId() != null) {
                    authors.add(row.authorId());
                }
            }
            Map<UUID, Relationship> relationships = authors.isEmpty()
                    ? Map.of()
                    : socialGraph.relationships(viewerId, authors);
            for (ConversationOutcomeStore.Unresolved row : rows) {
                if (row.authorId() == null || row.authorId().equals(viewerId)) {
                    continue; // resolved, not counted: see ConversationOutcomeStore.claimUnresolved
                }
                String relationship = FeedConversationModel.relationshipBucket(relationships.get(row.authorId()));
                if ("SELF".equals(relationship)) {
                    continue;
                }
                BucketDay key = new BucketDay(LocalDate.ofInstant(row.seenAt(), ZoneOffset.UTC), relationship,
                        row.source() == null ? "UNKNOWN" : row.source());
                long[] c = counts.computeIfAbsent(key, k -> new long[2]);
                c[0]++;
                if (row.conversed()) {
                    c[1]++;
                }
            }
            store.markResolved(viewerId, rows.stream().map(ConversationOutcomeStore.Unresolved::postId).toList());
        });

        counts.forEach((key, c) -> store.addOutcomes(key.day(), key.relationship(), key.source(), c[0], c[1]));
        return claimed.size();
    }

    private record BucketDay(LocalDate day, String relationship, String source) {
    }
}
