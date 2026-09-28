package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.comments.api.CommentCreated;
import com.nexora.feed.infrastructure.ConversationOutcomeStore;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/**
 * Records that a feed impression was followed by a conversation.
 *
 * <p>On {@code comments.CommentCreated} — which covers top-level comments and replies, and is not raised for a comment
 * held for the author's approval — sets {@code feed_seen_marker.conversed} on the commenter's impression of the post,
 * if they were first shown it at most 24 hours before commenting and the impression has not yet been folded into the
 * aggregate. That flag lives and dies with the seven-day marker; {@link FeedConversationOutcomeWorker} turns it into
 * bucket counts, and nothing per viewer outlives the marker.
 *
 * <p>Idempotent (the update sets a flag), so the at-least-once drain is harmless. A payload with no commenter or post
 * is a no-op rather than a retry: it is permanent, and throwing would only burn the event's attempts.
 */
@Component
public class FeedConversationOutcomeHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(FeedConversationOutcomeHandler.class);

    private final ConversationOutcomeStore outcomes;

    public FeedConversationOutcomeHandler(ConversationOutcomeStore outcomes) {
        this.outcomes = outcomes;
    }

    @Override
    public Set<String> handles() {
        return Set.of(CommentCreated.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        if (payload == null) {
            return;
        }
        UUID commenter = uuid(payload, "authorId");
        UUID postId = uuid(payload, "postId");
        if (commenter == null || postId == null) {
            return;
        }
        // The comment's own timestamp, so a delayed drain does not push a reply outside the window it was inside.
        Instant commentedAt = instant(payload, "createdAt");
        if (commentedAt == null) {
            commentedAt = instant(payload, "occurredAt");
        }
        if (commentedAt == null) {
            return;
        }
        int marked = outcomes.markConversed(commenter, postId, commentedAt);
        if (marked > 0) {
            log.debug("Impression of {} marked as followed by a conversation", postId);
        }
    }

    private static UUID uuid(JsonNode payload, String field) {
        JsonNode node = payload.get(field);
        if (node == null || !node.isTextual()) {
            return null;
        }
        try {
            return UUID.fromString(node.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** Jackson writes an {@code Instant} as ISO text or as epoch seconds with a fraction, depending on the mapper. */
    private static Instant instant(JsonNode payload, String field) {
        JsonNode node = payload.get(field);
        if (node == null || node.isNull()) {
            return null;
        }
        try {
            if (node.isNumber()) {
                java.math.BigDecimal seconds = node.decimalValue();
                long whole = seconds.longValue();
                long nanos = seconds.subtract(java.math.BigDecimal.valueOf(whole))
                        .movePointRight(9).longValue();
                return Instant.ofEpochSecond(whole, nanos);
            }
            return Instant.parse(node.asText());
        } catch (RuntimeException e) {
            return null;
        }
    }
}
