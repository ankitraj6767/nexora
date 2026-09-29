package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostDeleted;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Removes a deleted post from every timeline it was fanned out to.
 *
 * <h2>The gap this closes</h2>
 * {@code TimelineEntryRepository.deleteByPost} was written, indexed for and documented, and had no caller —
 * because {@code posts} published only {@code PostCreated}. So a deleted post left its timeline rows behind
 * until {@code FeedMaintenanceWorker} pruning happened to reach them, which for a quiet account could be
 * never. Hydration drops the post, so the visible symptom was a feed page one item short rather than a
 * disclosure, which is precisely why it survived: nothing looked broken.
 *
 * <p>{@code posts} now publishes {@link PostDeleted} and this consumes it. Note the direction — {@code posts}
 * still has no idea {@code feed} exists, which is what keeps either extractable.
 *
 * <h2>Idempotent by construction</h2>
 * Delivery is at-least-once, so this can be handed the same event twice. A second delete matches no rows and
 * returns zero, which is the cheapest possible form of idempotency: there is no bookkeeping to get wrong, and
 * no {@code ON CONFLICT} clause to forget. Deletes are the one handler shape that gets this for free.
 *
 * <h2>Why it does not touch the seen markers</h2>
 * {@code feed_seen_marker} rows for a deleted post are left alone. They are keyed by (viewer, post) and cost
 * one row each; deleting them would double the write cost of every deletion to reclaim space that the marker
 * table's own retention already reclaims. More importantly a marker is a record that somebody saw something,
 * which is useful for a moment after the post is gone — a repetition penalty should not forget that a viewer
 * has already been shown a post just because the author removed it while they were scrolling.
 */
@Component
public class FeedPurgeHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(FeedPurgeHandler.class);

    private final TimelineEntryRepository timeline;

    public FeedPurgeHandler(TimelineEntryRepository timeline) {
        this.timeline = timeline;
    }

    @Override
    public Set<String> handles() {
        // PostArchived as well (V1060): an archived post is readable by its author alone, so its timeline rows are
        // purged the same way — hydration would drop them anyway, but a feed page one item short per archived post
        // is the silent degradation the class comment describes. Unarchive does not re-fan-out (see PostUnarchived).
        // PostRemovedByCommunity (V1078) likewise: a community's moderators took the post out, and it is readable by
        // its author alone from then on, permanently.
        return Set.of(PostDeleted.TYPE, com.nexora.posts.api.PostEvents.PostArchived.TYPE,
                com.nexora.posts.api.PostEvents.PostRemovedByCommunity.TYPE);
    }

    /**
     * Purges the post's timeline rows.
     *
     * <p>One statement, whatever the fan-out width. {@code timeline_entry_post_idx} makes it an index scan
     * rather than the table scan a naive delete would be — which matters, because a popular post can have been
     * fanned out to tens of thousands of timelines and this runs inside a drain batch.
     */
    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID postId = uuid(payload, "postId");
        if (postId == null) {
            // A malformed payload will not become well-formed on retry. Returning normally publishes it rather
            // than burning five attempts on something unfixable — the same choice FeedFanoutHandler makes.
            log.warn("Skipping timeline purge for event {}: no postId in the payload", event.getId());
            return;
        }

        int removed = timeline.deleteByPost(postId);
        if (removed > 0) {
            log.info("Purged {} timeline entr{} for deleted post {}",
                    removed, removed == 1 ? "y" : "ies", postId);
        } else {
            // Normal, and worth distinguishing from a failure: a private post was never fanned out, and a
            // redelivered event finds nothing the second time.
            log.debug("No timeline entries to purge for post {}", postId);
        }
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
}
