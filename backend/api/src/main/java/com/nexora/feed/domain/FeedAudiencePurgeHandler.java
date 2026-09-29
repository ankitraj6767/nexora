package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostEvents;
import com.nexora.privacy.api.Audience;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Removes a post from the timelines of readers its narrowed audience no longer admits.
 *
 * <h2>What this is for, and what it is not</h2>
 * Fan-out writes a post to every follower's timeline whatever its audience, and hydration re-runs the privacy gate
 * on every read — so a reader who fell out of the audience never <em>sees</em> the post. This is not the control.
 * What it fixes is the {@link FeedPurgeHandler} problem in a new place: a {@code PUBLIC → FRIENDS} edit left one
 * dead row per non-friend follower, each costing a slot on a feed page that then rendered one item short with no
 * visible reason. {@code PostAudienceChanged} was published for exactly this consumer and had none.
 *
 * <h2>Narrowing only, decided from current state</h2>
 * The event says what the audience became; the post is re-read through {@link PostAccess#searchSnapshot} and the
 * <b>current</b> audience decides. A late event that drains after the author widened the post again therefore
 * purges nothing. Widening never re-fills timelines: there is no re-fan-out, the same choice {@code PostUnarchived}
 * makes.
 *
 * <h2>Under-inclusive by construction</h2>
 * A purge that removes a row the reader is still entitled to costs them a feed entry; a purge that leaves a row
 * costs nothing, because the gate drops it. So every rule below errs towards keeping:
 * <ul>
 *   <li>{@code FOLLOWERS} keeps readers who follow the author; {@code FRIENDS} keeps friends — the same
 *       relationship bits the evaluator's audience stage reads.</li>
 *   <li>{@code CLOSE_FRIENDS} keeps friends. Close friends are granted only to friends
 *       ({@code RelationshipWriteService.addCloseFriend}), so a non-friend cannot be one; a friend who is not on the
 *       list keeps a dead row, which the gate drops.</li>
 *   <li>{@code PRIVATE} keeps the author's own row only.</li>
 *   <li>{@code CUSTOM} purges nothing: the list lives in {@code posts_custom_audience_member}, which only
 *       {@code posts} can read, and the gate already handles it.</li>
 *   <li>Page fan-out rows are never touched: a page post's readers are the page's followers, not the operator's
 *       relationships.</li>
 * </ul>
 *
 * <h2>Idempotent</h2>
 * Deletes only. A redelivery finds the rows already gone and deletes nothing.
 */
@Component
public class FeedAudiencePurgeHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(FeedAudiencePurgeHandler.class);

    /** Timeline holders per relationship batch; bounded like every other fan-out walk. */
    static final int BATCH = 500;

    private static final UUID START = new UUID(0L, 0L);

    private final TimelineEntryRepository timeline;
    private final PostAccess posts;
    private final SocialGraph socialGraph;

    public FeedAudiencePurgeHandler(TimelineEntryRepository timeline, PostAccess posts, SocialGraph socialGraph) {
        this.timeline = timeline;
        this.posts = posts;
        this.socialGraph = socialGraph;
    }

    @Override
    public Set<String> handles() {
        return Set.of(PostEvents.PostAudienceChanged.TYPE);
    }

    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID postId = uuid(payload, "postId");
        if (postId == null) {
            log.warn("Skipping audience purge for event {}: no postId in the payload", event.getId());
            return;
        }
        Optional<PostAccess.PostSearchSnapshot> snapshot = posts.searchSnapshot(postId);
        if (snapshot.isEmpty()) {
            // Deleted or archived since: FeedPurgeHandler owns that removal.
            return;
        }
        Audience current = Audience.parse(snapshot.get().audience()).orElse(null);
        Audience previous = Audience.parse(text(payload, "previousAudience")).orElse(null);
        if (!narrowed(previous, current)) {
            return;
        }
        UUID authorId = snapshot.get().authorId();
        int removed = purge(postId, authorId, current);
        if (removed > 0) {
            log.info("Purged {} timeline entr{} for post {} after its audience narrowed to {}",
                    removed, removed == 1 ? "y" : "ies", postId, current);
        }
    }

    /**
     * Whether the current audience is one this handler can act on and is narrower than before.
     *
     * <p>{@code previous} may be absent or {@code CUSTOM}, which is not comparable; the current audience alone then
     * decides, because who it admits does not depend on where it came from.
     */
    static boolean narrowed(Audience previous, Audience current) {
        if (current == null || current == Audience.PUBLIC || current == Audience.CUSTOM) {
            return false;
        }
        if (previous == null || !previous.isComparable()) {
            return true;
        }
        return current.breadth() < previous.breadth();
    }

    private int purge(UUID postId, UUID authorId, Audience audience) {
        int removed = 0;
        UUID after = START;
        while (true) {
            List<UUID> holders = timeline.findHoldersOfPost(postId, authorId, after, Limit.of(BATCH));
            if (holders.isEmpty()) {
                break;
            }
            List<UUID> evict = notAdmitted(authorId, audience, holders);
            if (!evict.isEmpty()) {
                removed += timeline.deleteByPostForViewers(postId, evict);
            }
            after = holders.get(holders.size() - 1);
            if (holders.size() < BATCH) {
                break;
            }
        }
        return removed;
    }

    /**
     * The holders the audience no longer admits.
     *
     * <p>Relationships are resolved from the <b>author's</b> side in one batch: {@code targetFollowsViewer} is "this
     * holder follows the author", and {@code friends} is symmetric.
     */
    List<UUID> notAdmitted(UUID authorId, Audience audience, List<UUID> holders) {
        if (audience == Audience.PRIVATE) {
            return holders;
        }
        Map<UUID, Relationship> relationships = socialGraph.relationships(authorId, holders);
        List<UUID> evict = new ArrayList<>();
        for (UUID holder : holders) {
            Relationship relationship = relationships.get(holder);
            if (relationship == null) {
                // The batch contract says every id is present; a miss is kept, the safe direction here.
                continue;
            }
            boolean admitted = switch (audience) {
                case FOLLOWERS -> relationship.targetFollowsViewer();
                case FRIENDS, CLOSE_FRIENDS -> relationship.friends();
                default -> true;
            };
            if (!admitted) {
                evict.add(holder);
            }
        }
        return evict;
    }

    private static UUID uuid(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        if (value == null || value.isNull()) {
            return null;
        }
        try {
            return UUID.fromString(value.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }
}
