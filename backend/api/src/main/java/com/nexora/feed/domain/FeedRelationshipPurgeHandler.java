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
 * <h2>Both directions on a block and an unfriend, one on an unfollow</h2>
 * A block is symmetric ({@code PRIVACY_MODEL.md} §4.1: A sees nothing of B, B sees nothing of A) so both
 * timelines are purged. An unfriend is symmetric too, for a simpler reason: a friendship is one edge that
 * fanned out in both directions, so both timelines hold {@code FRIEND}-sourced rows by the other party.
 *
 * <p>An unfollow is the odd one out and is one-directional: A no longer wants B's posts, but B's timeline is
 * unaffected because B never had A's posts by virtue of A following them.
 *
 * <h2>Scoped by source, except for a block</h2>
 * An unfollow removes only {@code Source.FOLLOW} rows and an unfriend only {@code Source.FRIEND} rows, because
 * ending one relationship must not strip posts that arrived through a different one — a shared community, a
 * page the viewer still follows, or (exactly the pair below) the follow edge that survives an unfriend. A block
 * stays unscoped, because a block severs every path at once.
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
        return Set.of(
                GraphEvents.UserBlocked.TYPE,
                GraphEvents.FollowRemoved.TYPE,
                GraphEvents.FriendshipRemoved.TYPE);
    }

    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        switch (event.getEventType()) {
            case GraphEvents.UserBlocked.TYPE -> purgeBlock(event, payload);
            case GraphEvents.FriendshipRemoved.TYPE -> purgeUnfriend(event, payload);
            default -> purgeUnfollow(event, payload);
        }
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
            // report needs to be able to follow it. The pair is already recorded by the block row itself
            // (socialgraph_block), so this adds no new disclosure. A block deliberately writes no
            // security_audit_event row: it is a user's own preference rather than a privileged action (brief
            // §87), and an append-only, hash-chained copy of who blocked whom would outlive the block row and
            // the account erasure that removes it.
            log.info("Purged {} + {} timeline entries for the block between {} and {}",
                    fromBlocker, fromBlocked, blockerId, blockedId);
        }
    }

    /**
     * Removes the {@code FRIEND}-sourced rows a dissolved friendship put on both timelines.
     *
     * <h2>Why this runs even when a block already purged everything</h2>
     * The block cascade publishes {@code FriendshipRemoved} with {@code cascaded = true} alongside
     * {@code UserBlocked}, and {@link #purgeBlock} removes every row by that author unscoped — a superset of the
     * work here. Skipping the cascaded case would save two statements on an action that is rare by nature.
     *
     * <p>It is not skipped, and the reason is not thoroughness. Skipping would make this handler's correctness
     * depend on a <em>different</em> event having been delivered successfully. The two are separate outbox rows
     * with separate attempt counters: {@code UserBlocked} can exhaust its retries and land in
     * {@code platform_dead_letter_event} while {@code FriendshipRemoved} drains cleanly. In that case a
     * conditional skip leaves the timeline rows of somebody who has just blocked a harasser entirely in place,
     * and the decision to leave them was taken by a branch that looked like an optimisation. Two redundant
     * deletes against an indexed key are the cheaper side of that trade.
     *
     * <p>Both directions, unlike an unfollow. One friendship row fanned out both ways, so both parties hold
     * {@code FRIEND}-sourced entries authored by the other.
     *
     * <p>Scoped to {@code FRIEND}, and the pair that makes this load-bearing rather than tidy: two accounts can
     * be friends <em>and</em> follow each other. Unfriending ends one edge and leaves the other, so an unscoped
     * delete here would strip posts the surviving follow edge is still entitled to deliver — and the next
     * fan-out would not bring back the ones already published.
     */
    private void purgeUnfriend(OutboxEvent event, JsonNode payload) {
        UUID removedBy = uuid(payload, "removedBy");
        UUID formerFriendId = uuid(payload, "formerFriendId");
        if (removedBy == null || formerFriendId == null) {
            log.warn("Skipping unfriend timeline purge for event {}: incomplete pair in the payload",
                    event.getId());
            return;
        }

        int fromRemover = timeline.deleteByViewerAndAuthorAndSource(
                removedBy, formerFriendId, Source.FRIEND);
        int fromFormerFriend = timeline.deleteByViewerAndAuthorAndSource(
                formerFriendId, removedBy, Source.FRIEND);

        if (fromRemover + fromFormerFriend > 0) {
            log.info("Purged {} + {} friend-sourced timeline entries after the friendship between {} and {} ended",
                    fromRemover, fromFormerFriend, removedBy, formerFriendId);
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
