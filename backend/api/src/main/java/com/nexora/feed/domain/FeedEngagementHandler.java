package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.comments.api.CommentCreated;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostAccess;
import com.nexora.reactions.api.ReactionCreated;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Keeps the timeline's cached engagement counts in step with the post row.
 *
 * <h2>What this fixes</h2>
 * {@code FeedRanker.engagementQuality} takes a reaction count and a comment count, and
 * {@code FeedService.rank} passed literal zeros — because loading real counts at read time is a query per
 * candidate or a join across a module boundary, and both were rejected. So the engagement weight, the largest
 * of the non-relationship weights at 0.8, multiplied zero for every post in every feed. The
 * {@code contentQuality} term was collateral: its only signal is "has this post any engagement at all", which
 * was permanently false. Two of nine terms inert.
 *
 * <p>This handler supplies the input by caching the counts on the timeline row, where the read path already
 * has them for free.
 *
 * <h2>Set from the source, never increment</h2>
 * The refresh reads {@code posts_post} and writes what it finds. The tempting alternative — increment on each
 * event — is wrong here for a specific reason: {@code reactions} publishes {@code ReactionCreated} and
 * publishes <b>nothing at all</b> when a reaction is removed, deliberately. An increment-driven cache would
 * therefore only ever climb, and every un-react would widen a gap that nothing closes. Reading the
 * authoritative value means each event repairs whatever the last one missed, and the at-least-once drain
 * becomes harmless rather than a source of double counting.
 *
 * <p>That also makes this handler trivially idempotent, which {@link DomainEventHandler} requires.
 *
 * <h2>Why not extend {@code FeedFanoutHandler}</h2>
 * It could have taken three more event types. Kept separate because the two do genuinely different work with
 * different failure consequences: a missed fan-out means somebody's post is invisible, and a missed count
 * refresh means one post is ranked slightly low until the next reaction. Sharing a class would mean sharing a
 * transaction and a retry budget between them, so a repeatedly failing count refresh could starve retries for
 * the fan-out of a post that is not in anybody's feed yet.
 *
 * <h2>Comment counts on a comment's own reactions</h2>
 * {@code ReactionCreated} carries a {@code targetType} of {@code POST} or {@code COMMENT}. Only {@code POST}
 * is acted on: a reaction on a comment does not change the post's reaction count, and treating it as though it
 * did would inflate the ranking of any post with a busy comment thread. The comment volume is already
 * represented by {@code comment_count}, weighted 1.6× reactions in the ranker.
 */
@Component
public class FeedEngagementHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(FeedEngagementHandler.class);

    /** The {@code targetType} value on {@link ReactionCreated} that means a post. */
    private static final String TARGET_POST = "POST";

    private final TimelineEntryRepository timeline;
    private final PostAccess posts;

    public FeedEngagementHandler(TimelineEntryRepository timeline, PostAccess posts) {
        this.timeline = timeline;
        this.posts = posts;
    }

    @Override
    public Set<String> handles() {
        return Set.of(ReactionCreated.TYPE, CommentCreated.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID postId = postIdOf(event, payload);
        if (postId == null) {
            return;
        }

        Optional<PostAccess.EngagementCounts> counts = posts.engagementCounts(postId);
        if (counts.isEmpty()) {
            /*
             * The post has been deleted between the engagement and this drain. Returning without writing is
             * the point: writing zeros would overwrite the real counts on every timeline row that the purge
             * has not reached yet, and those rows are still ranked until it does. A deleted post is dropped at
             * hydration anyway, so its cached counts stop mattering.
             */
            log.debug("No engagement refresh for {}: the post is gone", postId);
            return;
        }

        int updated = timeline.refreshEngagement(postId, counts.get().reactionCount(),
                counts.get().commentCount());

        // Zero is the normal case for a post by an author above the fan-out threshold, which has exactly one
        // timeline row (the author's own) and may already match. Logged at trace-level detail only.
        log.debug("Refreshed engagement for post {} to {} reaction(s)/{} comment(s) across {} timeline row(s)",
                postId, counts.get().reactionCount(), counts.get().commentCount(), updated);
    }

    /**
     * The post this event is about, or null when it is not about one.
     *
     * <p>Reads the payload as a tree rather than deserialising the event record, which is what
     * {@link DomainEventHandler} prescribes so that an additive change to an event does not break a consumer
     * that never looked at the new field.
     */
    private UUID postIdOf(OutboxEvent event, JsonNode payload) {
        if (payload == null) {
            return null;
        }

        if (CommentCreated.TYPE.equals(event.getEventType())) {
            return uuid(payload, "postId");
        }

        if (ReactionCreated.TYPE.equals(event.getEventType())) {
            JsonNode targetType = payload.get("targetType");
            if (targetType == null || !TARGET_POST.equals(targetType.asText())) {
                // A reaction on a comment. See the class comment: it is not a post reaction and must not be
                // counted as one.
                return null;
            }
            return uuid(payload, "targetId");
        }

        // A type this handler declared and does not recognise, which would mean handles() and this method have
        // drifted apart. Loud, because it is a coding error rather than a data problem.
        log.warn("FeedEngagementHandler was given {}, which it does not know how to read",
                event.getEventType());
        return null;
    }

    private static UUID uuid(JsonNode payload, String field) {
        JsonNode node = payload.get(field);
        if (node == null || node.isNull() || !node.isTextual()) {
            return null;
        }
        try {
            return UUID.fromString(node.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
