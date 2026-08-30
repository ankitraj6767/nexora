package com.nexora.stories.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The domain events {@code stories} publishes.
 *
 * <h2>No event carries the story's text or its media key</h2>
 * Outbox rows are durable, are copied into logs and dead-letter tables, and outlive the row they describe. A
 * story's whole premise is that it disappears; an event carrying its body would make that false in the one
 * place nobody thinks to look. A consumer that needs content loads it through {@link StoryAccess}, which
 * re-reads and re-authorizes — and which returns empty once the story has expired, so a replayed event
 * cannot resurrect it.
 *
 * <h2>There is deliberately no {@code StoryViewed}</h2>
 * A view is written directly by {@code stories} rather than published, because a view event would be the
 * highest-volume event in the system by an order of magnitude and its only consumer is the author's own
 * viewer list — which is a row in the same module. Publishing it would put "who watched what" into the
 * outbox, the dead-letter table and every consumer's logs, for no consumer's benefit.
 */
public final class StoryEvents {

    private StoryEvents() {
    }

    /**
     * A story was published.
     *
     * <p>Carries {@code audience} for the same reason {@code CommunityCreated} carries visibility: a
     * consumer's first decision is almost always whether the thing is public, and making it re-read to find
     * that out gives every consumer one chance to forget.
     *
     * @param mentionedUserIds accounts named by a {@code MENTION} sticker whose privacy settings <b>allowed</b>
     *                        the mention. A refused mention is absent here, so it cannot produce the
     *                        notification the setting was specifically declining
     */
    public record StoryPublished(
            UUID eventId,
            UUID storyId,
            UUID authorId,
            String kind,
            String audience,
            List<UUID> mentionedUserIds,
            Instant expiresAt,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "stories.StoryPublished";

        public StoryPublished {
            mentionedUserIds = mentionedUserIds == null ? List.of() : List.copyOf(mentionedUserIds);
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return storyId;
        }

        @Override
        public String aggregateType() {
            return "story";
        }

        @Override
        public UUID actorId() {
            return authorId;
        }
    }

    /**
     * A story is gone: deleted by its author, removed by moderation, or expired.
     *
     * <p>One event for all three, distinguished by {@code reason}, because every consumer does the same work
     * — drop it from any surface holding it. Three events would be three chances to handle only two.
     */
    public record StoryRemoved(
            UUID eventId,
            UUID storyId,
            UUID authorId,
            String reason,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "stories.StoryRemoved";

        /** Why it went. */
        public enum Reason {
            /** The author deleted it. */
            AUTHOR,
            /** The configured duration elapsed. */
            EXPIRED,
            /** An enforcement decision removed it. */
            MODERATION,
            /** The author's account was erased. */
            ACCOUNT_ERASURE
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return storyId;
        }

        @Override
        public String aggregateType() {
            return "story";
        }

        @Override
        public UUID actorId() {
            return authorId;
        }
    }
}
