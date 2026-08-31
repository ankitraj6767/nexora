package com.nexora.shortvideo.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * The domain events {@code shortvideo} publishes.
 *
 * <h2>There is no {@code ShortVideoPublished}</h2>
 * Publishing a short video raises {@code posts.PostCreated} for its companion post, and that is the event every
 * consumer wants: fan-out, search indexing and mention notifications all already handle it. A second event for
 * the same act would mean every consumer had to decide which one to listen to, and the ones that listened to
 * both would double-count.
 *
 * <p>What is published here is the one thing the post does not express: watch telemetry crossing a threshold.
 * Nothing consumes it yet, and it exists because the alternative — a recommendation worker polling the watch
 * table — is the shape that turns a telemetry table into a read-path dependency.
 */
public final class ShortVideoEvents {

    private ShortVideoEvents() {
    }

    /**
     * A video's watch counters crossed a reporting threshold.
     *
     * <p>Emitted at coarse milestones rather than per watch, because per-watch would make this the
     * highest-volume event in the outbox by two orders of magnitude — a scrolling session would produce dozens
     * of rows for a signal whose only use is a periodic recompute.
     *
     * @param milestone the threshold crossed: {@code 100}, {@code 1000}, {@code 10000}…
     */
    public record WatchMilestoneReached(
            UUID eventId,
            UUID itemId,
            UUID authorId,
            long milestone,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "shortvideo.WatchMilestoneReached";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return itemId;
        }

        @Override
        public String aggregateType() {
            return "short_video";
        }

        @Override
        public UUID actorId() {
            return authorId;
        }
    }
}
