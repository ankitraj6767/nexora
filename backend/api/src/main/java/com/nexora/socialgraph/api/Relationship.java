package com.nexora.socialgraph.api;

import java.util.UUID;

/**
 * Every relationship fact between one viewer and one target, resolved once.
 *
 * <p>This record is the reason privacy checks do not become an N+1 disaster. A feed page shows 20 posts
 * by up to 20 authors, and the visibility algorithm asks six questions about each
 * ({@code PRIVACY_MODEL.md} §3.1). Answered per post that is 120 queries; answered by loading one of
 * these per author in a single batch it is six, regardless of page size.
 *
 * <p><b>Direction matters and is not symmetric.</b> {@code viewerFollowsTarget} and
 * {@code targetFollowsViewer} are separate fields because follows are asymmetric, and
 * {@code targetListsViewerAsCloseFriend} is deliberately one-directional: the {@code CLOSE_FRIENDS}
 * audience means "the people the author chose", never "a mutual tier". Getting that backwards would show
 * a close-friends post to somebody the author did not pick.
 *
 * <p>{@code blocked} is already the bidirectional answer. There is no one-way block in Nexora — a
 * one-way block leaves the blocker visible to the person they are trying to get away from — so the
 * evaluator never has to remember to check both directions.
 *
 * @param viewerId                       the viewer, or {@code null} for an anonymous reader
 * @param targetId                       the account being viewed
 * @param self                           true when viewer and target are the same account
 * @param blocked                        true if <em>either</em> has blocked the other
 * @param viewerFollowsTarget            an <b>ACTIVE</b> follow edge; a pending one grants nothing
 * @param targetFollowsViewer            the reverse edge
 * @param friends                        a mutual, accepted friendship
 * @param targetListsViewerAsCloseFriend the author put the viewer on their close-friends list
 * @param viewerMutedTarget              shapes the viewer's own distribution, never access
 * @param targetRestrictsViewer          the quiet control; the viewer is never told
 * @param mutualFriendCount              for {@code FRIENDS_OF_FRIENDS}; {@code -1} when not computed
 */
public record Relationship(
        UUID viewerId,
        UUID targetId,
        boolean self,
        boolean blocked,
        boolean viewerFollowsTarget,
        boolean targetFollowsViewer,
        boolean friends,
        boolean targetListsViewerAsCloseFriend,
        boolean viewerMutedTarget,
        boolean targetRestrictsViewer,
        int mutualFriendCount
) {

    /** Mutual follow. Used for message-request routing and some default settings. */
    public boolean mutualFollow() {
        return viewerFollowsTarget && targetFollowsViewer;
    }

    /**
     * Whether the viewer is a friend of a friend.
     *
     * <p>Returns false when the count was not computed, which is the safe direction: an uncomputed
     * count must not widen an audience.
     */
    public boolean friendOfFriend() {
        return mutualFriendCount > 0;
    }

    /** The anonymous reader. Every relationship is false, which is exactly right. */
    public static Relationship anonymous(UUID targetId) {
        return new Relationship(null, targetId, false, false, false, false, false, false, false,
                false, -1);
    }

    /** The viewer looking at their own account. */
    public static Relationship ownAccount(UUID userId) {
        return new Relationship(userId, userId, true, false, false, false, false, false, false,
                false, -1);
    }

    /**
     * A relationship where nothing is known and nothing is granted.
     *
     * <p>Returned by the batch loader for an id it could not resolve. Denying is the only safe default:
     * a missing snapshot must never look like a friendship.
     */
    public static Relationship none(UUID viewerId, UUID targetId) {
        return new Relationship(viewerId, targetId, false, false, false, false, false, false, false,
                false, -1);
    }
}
