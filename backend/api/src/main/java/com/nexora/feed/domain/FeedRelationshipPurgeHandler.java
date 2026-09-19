package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.feed.domain.TimelineEntryEntity.Source;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.GraphEvents;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Removes timeline entries when the relationship that put them there is destroyed.
 *
 * <h2>The gap this closes</h2>
 * {@code TimelineEntryRepository.deleteByViewerAndAuthor} carried the comment "The block path" and had exactly
 * one caller: the hide-author negative-signal branch in {@code FeedService}. No block path called it, because
 * {@code socialgraph.block()} published nothing. So blocking somebody left every post they had ever fanned out
 * sitting in the blocker's timeline table, and unfollowing left the same.
 *
 * <p>As with {@link FeedPurgeHandler}, this is not what makes the product correct — hydration filters blocked
 * and unfollowed authors either way. It is what stops those filtered rows consuming the viewer's page. The
 * failure mode was a feed that goes short or blank for no visible reason immediately after a block, which is
 * the worst possible moment for the product to look broken.
 *
 * <h2>Both directions on a block, one on an unfollow</h2>
 * A block is symmetric ({@code PRIVACY_MODEL.md} §4.1: A sees nothing of B, B sees nothing of A) so both
 * timelines are purged. An unfollow is one-directional: A no longer wants B's posts, but B's timeline is
 * unaffected because B never had A's posts by virtue of A following them.
 *
 * <p>Note what is deliberately <em>not</em> purged on unfollow: entries whose {@code source} is
 * {@code FRIEND} or {@code COMMUNITY}. The delete is by author, so it removes those too — and that is a real
 * over-reach worth naming rather than hiding. It is the correct trade today because a friend's posts are
 * re-fanned-out on their next post and the alternative is a source-aware delete that has to know the ranking
 * pipeline's source taxonomy. Recorded in {@code TODO.md}.
 *
 * <h2>Idempotent by construction</h2>
 * Deletes. A redelivery matches no rows and returns zero — the same free idempotency
 * {@link FeedPurgeHandler} relies on, and the reason neither handler needs a
 * {@code platform_consumed_event} row.
 */
@Component
public class FeedRelationshipPurgeHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(FeedRelationshipPurgeHandler.class);

    private final TimelineEntryRepository timeline;

    public FeedRelationshipPurgeHandler(TimelineEntryRepository timeline) {
        this.timeline = timeline;
    }

    @Override
    public Set<String> handles() {
        return Set.of(GraphEvents.UserBlocked.TYPE, GraphEvents.FollowRemoved.TYPE);
    }

    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        if (GraphEvents.UserBlocked.TYPE.equals(event.getEventType())) {
            purgeBlock(event, payload);
            return;
        }
        purgeUnfollow(event, payload);
    }

    private void purgeBlock(OutboxEvent event, JsonNode payload) {
        UUID blockerId = uuid(payload, "blockerId");
        UUID blockedId = uuid(payload, "blockedId");
        if (blockerId == null || blockedId == null) {
            // A malformed payload will not become well-formed on retry, so returning normally publishes it
            // rather than burning five attempts. Logged at warn because for a block this is a privacy
            // control failing to run, which is worth more than a debug line.
            log.warn("Skipping block timeline purge for event {}: incomplete pair in the payload",
                    event.getId());
            return;
        }

        int fromBlocker = timeline.deleteByViewerAndAuthor(blockerId, blockedId);
        int fromBlocked = timeline.deleteByViewerAndAuthor(blockedId, blockerId);

        if (fromBlocker + fromBlocked > 0) {
            // Ids are logged because this is a safety action and an operator investigating a harassment
            // report needs to be able to follow it. The pair is already in the audit trail of the block
            // itself, so this adds no new disclosure.
            log.info("Purged {} + {} timeline entries for the block between {} and {}",
                    fromBlocker, fromBlocked, blockerId, blockedId);
        }
    }

    private void purgeUnfollow(OutboxEvent event, JsonNode payload) {
        UUID followerId = uuid(payload, "followerId");
        UUID followeeId = uuid(payload, "followeeId");
        if (followerId == null || followeeId == null) {
            log.warn("Skipping unfollow timeline purge for event {}: incomplete pair in the payload",
                    event.getId());
            return;
        }

        // A pending edge never granted anything, so nothing was ever fanned out on its account. Skipping
        // saves a statement per rejected follow request, which is the common case for an account with
        // approval required.
        if (payload.path("pendingApproval").asBoolean(false)) {
            log.debug("Follow {} -> {} was pending; no timeline entries to purge", followerId, followeeId);
            return;
        }

        // Scoped to FOLLOW-sourced rows. The unscoped delete — which this used to call — removes every entry by
        // that author regardless of how it reached the timeline, so unfollowing somebody also stripped their
        // posts that had arrived through a shared community or a page the viewer still follows. Those are
        // memberships the viewer did not touch, and the result is a community timeline that quietly loses one
        // member's posts with no action that explains it.
        //
        // FOLLOW only, not FRIEND: a friendship is a separate edge and unfollowing does not end it.
        // FriendshipRemoved is what purges those, and it is handled on its own.
        int removed = timeline.deleteByViewerAndAuthorAndSource(
                followerId, followeeId, Source.FOLLOW);
        if (removed > 0) {
            log.info("Purged {} follow-sourced timeline entr{} after {} stopped following {}",
                    removed, removed == 1 ? "y" : "ies", followerId, followeeId);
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
