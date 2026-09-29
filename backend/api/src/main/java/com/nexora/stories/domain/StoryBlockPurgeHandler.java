package com.nexora.stories.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.GraphEvents;
import com.nexora.stories.infrastructure.StoryRepository;
import com.nexora.stories.infrastructure.StoryViewRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Evicts each party of a block from the other's story viewer lists.
 *
 * <h2>What the block does here</h2>
 * {@code PRIVACY_MODEL.md} §4.1: each party's stories are invisible to the other. The tray and the story reads
 * already enforce that ({@code StoryVisibility}), so neither can watch anything new. What was left behind was
 * the <em>history</em>: the {@code stories_view} rows written before the block, which the author's viewer list
 * ({@code GET /stories/{id}/viewers}) would keep rendering — the blocked person's name in the blocker's list, and
 * the blocker's name in theirs. {@code StoryService.viewers} now also filters blocked pairs at read time, so this
 * is not the control; it removes the rows so the counts stop including them and nothing downstream (export,
 * analytics, a future surface) has to remember to filter.
 *
 * <h2>Both directions, then recount</h2>
 * The blocker's views of the blocked account's stories and the reverse, each one statement. {@code view_count}
 * is recomputed from the table for every story touched ({@code StoryRepository.recountViews} is a SET, not a
 * decrement), so a redelivered event recounts to the same number.
 *
 * <p>Nothing is restored on unblock: a view is a record of something that happened, and a block ended by an
 * unblock does not make the deleted row true again.
 */
@Component
public class StoryBlockPurgeHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(StoryBlockPurgeHandler.class);

    private final StoryViewRepository views;
    private final StoryRepository stories;

    public StoryBlockPurgeHandler(StoryViewRepository views, StoryRepository stories) {
        this.views = views;
        this.stories = stories;
    }

    @Override
    public Set<String> handles() {
        return Set.of(GraphEvents.UserBlocked.TYPE);
    }

    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID blockerId = uuid(payload, "blockerId");
        UUID blockedId = uuid(payload, "blockedId");
        if (blockerId == null || blockedId == null || blockerId.equals(blockedId)) {
            log.warn("Skipping story view purge for event {}: incomplete pair in the payload", event.getId());
            return;
        }
        int removed = evict(blockerId, blockedId) + evict(blockedId, blockerId);
        if (removed > 0) {
            log.debug("Evicted {} story view row(s) between {} and {}", removed, blockerId, blockedId);
        }
    }

    /** Removes {@code viewerId}'s views of {@code authorId}'s stories and recounts the stories touched. */
    private int evict(UUID authorId, UUID viewerId) {
        List<UUID> touched = views.findStoriesOfAuthorViewedBy(authorId, viewerId);
        if (touched.isEmpty()) {
            return 0;
        }
        int removed = views.deleteViewsOfAuthorBy(authorId, viewerId);
        touched.forEach(stories::recountViews);
        return removed;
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
}
