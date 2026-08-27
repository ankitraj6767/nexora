package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.feed.infrastructure.PullAuthorRepository;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostCreated;
import com.nexora.privacy.api.Audience;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Materialises a new post into follower timelines.
 *
 * <p>Runs from the outbox drain, not inside the post request. That is the whole point of
 * {@code adr/0005}: creating a post must cost the author the same whether they have four followers or four
 * million, and a synchronous fan-out makes the request time proportional to audience size — so the most
 * popular accounts get the worst experience, and a celebrity posting becomes a latency incident for everyone
 * sharing the thread pool.
 *
 * <h2>The threshold, and why it is a threshold rather than a rule</h2>
 * Below {@code nexora.feed.fanout-threshold} followers, writing one row per follower is cheap and makes reads
 * trivial. Above it, the write cost stops being acceptable and the same posts are better fetched at read time
 * from a bounded author list. Neither strategy is right for both ends of the distribution, which is why this is
 * hybrid rather than a choice.
 *
 * <h2>Idempotency</h2>
 * The drain guarantees at-least-once. Both inserts use {@code ON CONFLICT DO NOTHING}, so a redelivered event
 * re-runs to no effect. Without that the second delivery would hit the primary key, fail the event, and retry
 * until exhausted — a duplicate turning into a stuck queue.
 *
 * <h2>What this does not do</h2>
 * It does not evaluate privacy. A timeline row is a <em>candidate</em>, and hydration re-applies the full gate,
 * so a row for a viewer who may not see the post produces a page one item shorter rather than a leak. Deciding
 * visibility here would mean a second copy of the evaluator and a fan-out that has to be re-run whenever a
 * setting changes.
 *
 * <p>It also skips {@code PRIVATE} posts entirely — nobody but the author can ever see one, so fanning it out
 * would be pure write cost for rows guaranteed to be filtered at read.
 */
@Component
public class FeedFanoutHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(FeedFanoutHandler.class);

    private final TimelineEntryRepository timeline;
    private final PullAuthorRepository pullAuthors;
    private final SocialGraph socialGraph;
    private final NexoraProperties.Feed config;

    public FeedFanoutHandler(TimelineEntryRepository timeline,
                             PullAuthorRepository pullAuthors,
                             SocialGraph socialGraph,
                             NexoraProperties properties) {
        this.timeline = timeline;
        this.pullAuthors = pullAuthors;
        this.socialGraph = socialGraph;
        this.config = properties.feed();
    }

    @Override
    public Set<String> handles() {
        return Set.of(PostCreated.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID postId = uuid(payload, "postId");
        UUID authorId = uuid(payload, "authorId");
        Instant createdAt = instant(payload, "createdAt");
        String audience = text(payload, "audience");

        if (postId == null || authorId == null || createdAt == null) {
            // A malformed payload will not become well-formed on retry. Returning normally sends it to
            // published rather than burning five attempts on something unfixable.
            log.warn("Skipping fan-out for event {}: incomplete payload", event.getId());
            return;
        }

        // The author's own timeline always, and first. Without it a new account with no followers would post
        // into an apparently empty feed and reasonably conclude the post failed.
        int written = insert(new UUID[]{authorId}, postId, authorId, createdAt,
                TimelineEntryEntity.Source.FOLLOW);

        if (Audience.PRIVATE.name().equals(audience)) {
            // One row, not zero. "Only me" means only me, and the author is somebody: a private note that
            // never appears in its writer's own feed looks like it failed to save. Going no further is the
            // saving — nobody else can ever see it, so fanning it out would be pure write cost for rows
            // guaranteed to be dropped at the gate.
            log.debug("Private post {} materialised for its author only", postId);
            return;
        }

        long followerCount = socialGraph.counts(authorId).followers();

        if (followerCount >= config.fanoutThreshold()) {
            // Large author: register for read-time pull instead of writing millions of rows.
            registerForPull(authorId, postId, followerCount);
            return;
        }

        UUID cursor = null;
        int batches = 0;
        while (true) {
            List<UUID> followers =
                    socialGraph.activeFollowerIds(authorId, cursor, config.fanoutBatchSize());
            if (followers.isEmpty()) {
                break;
            }
            written += insert(followers.toArray(UUID[]::new), postId, authorId, createdAt,
                    TimelineEntryEntity.Source.FOLLOW);
            cursor = followers.get(followers.size() - 1);
            batches++;

            if (followers.size() < config.fanoutBatchSize()) {
                break;
            }
            if (batches > guardRailBatches()) {
                // The threshold should have caught this. Stopping loudly beats looping: a misconfigured
                // threshold would otherwise let one event write for hours.
                log.error("Fan-out for post {} by {} exceeded {} batches; stopping. Check "
                                + "nexora.feed.fanout-threshold (currently {}).",
                        postId, authorId, guardRailBatches(), config.fanoutThreshold());
                break;
            }
        }

        log.debug("Fanned post {} by {} out to {} timeline row(s) in {} batch(es)",
                postId, authorId, written, batches);
    }

    /**
     * Records a large author on each follower's pull list.
     *
     * <p>Done once per post, which is redundant after the first — but the alternative is a separate
     * follow-time hook that has to be kept in step with follows, unfollows, blocks and approvals. An
     * idempotent insert on every post is a few conflicts and cannot drift out of date.
     */
    private void registerForPull(UUID authorId, UUID postId, long followerCount) {
        UUID cursor = null;
        int registered = 0;
        int batches = 0;
        while (true) {
            List<UUID> followers =
                    socialGraph.activeFollowerIds(authorId, cursor, config.fanoutBatchSize());
            if (followers.isEmpty()) {
                break;
            }
            registered += pullAuthors.registerFor(followers.toArray(UUID[]::new), authorId);
            cursor = followers.get(followers.size() - 1);
            batches++;
            if (followers.size() < config.fanoutBatchSize()) {
                break;
            }
        }
        log.info("Post {} by {} ({} followers, at or above threshold {}) routed to read-time pull; "
                        + "{} new pull registration(s)",
                postId, authorId, followerCount, config.fanoutThreshold(), registered);
    }

    private int insert(UUID[] userIds, UUID postId, UUID authorId, Instant createdAt,
                       TimelineEntryEntity.Source source) {
        return timeline.fanOut(userIds, postId, authorId, createdAt, source.name());
    }

    /** Enough batches to cover the threshold with headroom, so only a misconfiguration trips it. */
    private int guardRailBatches() {
        return Math.max(4, (config.fanoutThreshold() / Math.max(1, config.fanoutBatchSize())) * 2);
    }

    private static UUID uuid(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            return null;
        }
        try {
            return UUID.fromString(value.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static Instant instant(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            return null;
        }
        try {
            // Jackson writes an Instant as a decimal epoch by default and as ISO-8601 when configured to.
            // Accepting both means a Jackson configuration change cannot silently break fan-out.
            return value.isNumber()
                    ? Instant.ofEpochMilli((long) (value.asDouble() * 1000))
                    : Instant.parse(value.asText());
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }
}
