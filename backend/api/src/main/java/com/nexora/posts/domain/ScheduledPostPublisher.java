package com.nexora.posts.domain;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Publishes scheduled posts when they fall due.
 *
 * <h2>Publication happens here, not at scheduling</h2>
 * Scheduling a post writes a {@code SCHEDULED} row and raises nothing. This worker is what flips it to
 * {@code PUBLISHED} and raises {@code PostCreated}, so fan-out, search indexing, hashtag counts and mention
 * notifications all happen at the moment the post goes live — a mention in a post scheduled for Friday notifies
 * on Friday, which is the only behaviour that makes scheduling mean anything.
 *
 * <h2>Idempotent, and safe with more than one publisher</h2>
 * The claim is {@code SELECT … FOR UPDATE SKIP LOCKED} (see {@code PostRepository#claimDueScheduled}) inside the
 * transaction that performs the flip, and the flip itself is guarded on {@code state = 'SCHEDULED'}. So two
 * processes running this job take disjoint batches, a pass that crashes after claiming releases its locks with
 * nothing changed, and a post can be published exactly once however often a pass is retried.
 *
 * <h2>Where it runs</h2>
 * In every process that has scheduling enabled and {@code nexora.posts.scheduling.enabled} true — the API and
 * {@code nexora-workers} both scan {@code com.nexora}, the same way the outbox drain is placed. The gateway does
 * not enable scheduling at all ({@code NexoraRealtimeApplication}).
 */
@Component
@ConditionalOnProperty(name = "nexora.posts.scheduling.enabled", matchIfMissing = true)
public class ScheduledPostPublisher {

    private static final Logger log = LoggerFactory.getLogger(ScheduledPostPublisher.class);

    /** Batches per pass, so a backlog after downtime drains quickly but one pass is still bounded. */
    private static final int MAX_BATCHES = 20;

    private final PostService posts;
    private final PostSchedulingProperties properties;
    private final ObjectProvider<MeterRegistry> meters;

    public ScheduledPostPublisher(PostService posts, PostSchedulingProperties properties,
                                  ObjectProvider<MeterRegistry> meters) {
        this.posts = posts;
        this.properties = properties;
        this.meters = meters;
    }

    /**
     * One pass. Every fifteen seconds by default, so a post publishes within a quarter-minute of its time — the
     * five-minute minimum lead is what makes that precision more than enough.
     *
     * <p>{@link PostService#publishDueScheduled} opens its own transaction per batch through the Spring proxy —
     * this method is deliberately not transactional, so one slow batch never holds the locks of the next.
     */
    @Scheduled(fixedDelayString = "${nexora.posts.scheduling.interval-ms:15000}",
            initialDelayString = "${nexora.posts.scheduling.initial-delay-ms:20000}")
    public void publishDue() {
        try {
            int published = 0;
            for (int batch = 0; batch < MAX_BATCHES; batch++) {
                PostService.PublishOutcome outcome;
                try {
                    outcome = posts.publishDueScheduled(properties.batchSize());
                } catch (RuntimeException e) {
                    // One post in the batch could not be published, and the whole batch rolled back with it. The
                    // claim is ordered by due time, so retrying the batch would hit the same post first on every
                    // pass and nothing behind it would ever publish. Isolate instead: every due post in its own
                    // transaction, and the one that fails moves back by the retry interval.
                    log.warn("Scheduled post batch failed; publishing this pass post by post", e);
                    published += publishIsolated();
                    break;
                }
                published += outcome.published();
                if (outcome.claimed() < properties.batchSize()) {
                    break;
                }
            }
            if (published > 0) {
                log.info("Published {} scheduled post(s)", published);
                MeterRegistry registry = meters.getIfAvailable();
                if (registry != null) {
                    registry.counter("nexora.posts.scheduled.published").increment(published);
                }
            }
        } catch (RuntimeException e) {
            // Never let the scheduler thread die. A dead publisher is silent, and its symptom is posts that never
            // appear — noticed by their authors, one support ticket at a time.
            log.error("Scheduled post publication pass failed", e);
        }
    }

    /** Publishes each due post in its own transaction, deferring any that fails. */
    private int publishIsolated() {
        int published = 0;
        for (java.util.UUID postId : posts.dueScheduledIds(properties.batchSize())) {
            try {
                if (posts.publishDueOne(postId)) {
                    published++;
                }
            } catch (RuntimeException e) {
                log.error("Scheduled post {} could not be published; deferring it", postId, e);
                try {
                    posts.deferAfterFailure(postId);
                } catch (RuntimeException deferFailure) {
                    log.error("Could not defer scheduled post {}", postId, deferFailure);
                }
            }
        }
        return published;
    }
}
