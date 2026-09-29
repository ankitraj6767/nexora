package com.nexora.posts.domain;

import java.util.Collection;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Whether a post held for a community's approval can be reviewed by anybody, given the blocks around its author.
 *
 * <p>{@code PRIVACY_MODEL.md} §4.1 (communities row): a moderator in a block with the author — either direction —
 * cannot see the held post, and {@code PostService} refuses their approve/reject by id. Another moderator decides
 * it instead. This answers the remaining question: what if <em>every</em> moderator and the owner is in such a
 * block? Then nobody can ever decide the post.
 *
 * <h2>No platform-queue fallback, and why</h2>
 * The privacy model says such a post should route to the platform queue. That needs a moderation reason for it
 * ({@code ReportReason} is also the closed set of the public report form, and adding one means a new version of the
 * versioned {@code moderation_policy} taxonomy) and a staff decision that can publish a held community post, which
 * moderation does not have: a case staff could open but not resolve would be a dead end. So the post stays
 * pending, and the outcome here decides what the author may be told.
 *
 * <h2>What the author is told depends on whose block it is</h2>
 * <ul>
 *   <li>{@link Route#AUTHOR_BLOCKED_ALL} — the author has blocked every moderator. Telling them reveals nothing
 *       they do not know, and they can fix it (unblock, or delete the post), so it is surfaced
 *       ({@code PostView.pendingReviewUnavailable}).</li>
 *   <li>{@link Route#UNREVIEWABLE} — stuck, but at least one moderator's block is the moderator's own. Saying so
 *       would tell the author they were blocked, which §4.1 forbids, so it reads as ordinary pending. Logged for
 *       operators only.</li>
 * </ul>
 *
 * <p>Pure, so the rule is testable without a database: the caller supplies the moderator ids
 * ({@code CommunityAccess.moderatorIds}) and the two block sets ({@code SocialGraph.blockedAmong} /
 * {@code blockedByAmong}).
 */
final class CommunityModerationRouter {

    /**
     * How many moderators are checked. A community with more is treated as reviewable: one of them almost certainly
     * is not in a block, and an unbounded read on a post path is worse than a rare missed notice.
     */
    static final int MODERATORS_CHECKED = 200;

    enum Route {
        /** At least one moderator (or the owner) can review the post. */
        REVIEWABLE,
        /** Every moderator is in a block with the author, and the author placed every one of those blocks. */
        AUTHOR_BLOCKED_ALL,
        /** Every moderator is in a block with the author, and at least one of those blocks is the moderator's. */
        UNREVIEWABLE;

        /** Whether the post can never be decided as things stand. */
        boolean stuck() {
            return this != REVIEWABLE;
        }
    }

    private CommunityModerationRouter() {
    }

    /**
     * @param moderatorIds     the community's active moderators and owner, at most {@code limit} of them
     * @param blockedEitherWay the subset of {@code moderatorIds} in a block with the author in either direction
     * @param blockedByAuthor  the subset of {@code moderatorIds} the author has blocked
     * @param limit            the bound {@code moderatorIds} was read with; a full list may be incomplete
     */
    static Route route(List<UUID> moderatorIds, Collection<UUID> blockedEitherWay, Collection<UUID> blockedByAuthor,
                       int limit) {
        if (moderatorIds == null || moderatorIds.isEmpty()) {
            // Every community has an owner; an empty list means the owner row is gone, which is not something the
            // author caused or can fix, and not something to describe to them.
            return Route.UNREVIEWABLE;
        }
        if (moderatorIds.size() >= limit) {
            return Route.REVIEWABLE;
        }
        Set<UUID> either = blockedEitherWay == null ? Set.of() : Set.copyOf(blockedEitherWay);
        if (!either.containsAll(moderatorIds)) {
            return Route.REVIEWABLE;
        }
        Set<UUID> byAuthor = blockedByAuthor == null ? Set.of() : Set.copyOf(blockedByAuthor);
        return byAuthor.containsAll(moderatorIds) ? Route.AUTHOR_BLOCKED_ALL : Route.UNREVIEWABLE;
    }
}
