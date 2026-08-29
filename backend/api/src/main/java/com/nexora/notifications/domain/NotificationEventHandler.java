package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.comments.api.CommentCreated;
import com.nexora.communities.api.CommunityEvents;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostCreated;
import com.nexora.reactions.api.ReactionCreated;
import com.nexora.socialgraph.api.GraphEvents;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Turns domain events into notifications.
 *
 * <p>The only consumer that spans every module, and the reason none of those modules knows this one exists.
 * {@code posts} does not call {@code notifications}; it records that a post was created and stops caring.
 *
 * <h2>One handler, ten event types</h2>
 * Rather than ten classes differing by one line. {@link DomainEventHandler#handles()} is a declared set
 * precisely so this is possible, and the alternative — a class per event — would spread one policy (who gets
 * told about what) across ten files where it could drift.
 *
 * <h2>Every write is idempotent</h2>
 * Delivery is at-least-once, so this can be handed the same event twice.
 * {@link NotificationService#notify} checks for an existing notification with the same
 * (recipient, category, actor, target) and declines. That check is inside the service rather than here so it
 * cannot be forgotten by a future handler.
 *
 * <h2>Failures are swallowed per recipient, not per event</h2>
 * A post mentioning five people produces five notifications. If the third fails, the first two stand and the
 * event is <em>not</em> retried — retrying would re-deliver to the first two, and while the duplicate check
 * would catch that, relying on it for ordinary operation would make a real duplicate bug invisible. A
 * notification is discretionary; losing one is better than a retry storm.
 */
@Component
public class NotificationEventHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(NotificationEventHandler.class);

    private static final String TARGET_POST = "POST";
    private static final String TARGET_COMMENT = "COMMENT";
    private static final String TARGET_USER = "USER";
    private static final String TARGET_CONVERSATION = "CONVERSATION";
    private static final String TARGET_COMMUNITY = "COMMUNITY";

    /**
     * Recipients notified for one message.
     *
     * <p>Bounds a group send: a 256-person group would otherwise turn one message into 255 notification writes inside
     * one drain pass. The cap is above any realistic active group and exists so a pathological one cannot stall the
     * outbox — the drain worker's batch would be held open by a single event.
     */
    private static final int MAX_MESSAGE_RECIPIENTS_NOTIFIED = 64;

    /**
     * Mentions honoured per post or comment.
     *
     * <p>A body can name many accounts, and mention-spam is a real pattern: list thirty handles and thirty
     * people are pinged by one write. The extractor already caps resolved mentions; this is a second bound at
     * the notification layer, because the two limits protect different things — one bounds the stored spans,
     * this bounds how many people one action can reach.
     */
    private static final int MAX_MENTIONS_NOTIFIED = 10;

    /**
     * Moderators told about one join request.
     *
     * <p>{@code communities} already bounds the list it publishes. This is the second bound, at the layer that
     * does the writing, for the same reason {@link #MAX_MENTIONS_NOTIFIED} exists alongside the extractor's own
     * cap: the two protect different things, and a future publisher that forgets its bound should not be able to
     * stall a drain pass.
     */
    private static final int MAX_MODERATORS_NOTIFIED = 20;

    private final NotificationService notifications;

    public NotificationEventHandler(NotificationService notifications) {
        this.notifications = notifications;
    }

    @Override
    public Set<String> handles() {
        return Set.of(
                PostCreated.TYPE,
                CommentCreated.TYPE,
                ReactionCreated.TYPE,
                GraphEvents.FollowCreated.TYPE,
                GraphEvents.FriendRequestCreated.TYPE,
                GraphEvents.FriendshipCreated.TYPE,
                MessagingEvents.MessageSent.TYPE,
                MessagingEvents.MessageRequestAccepted.TYPE,
                CommunityEvents.MemberInvited.TYPE,
                CommunityEvents.JoinRequested.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        switch (event.getEventType()) {
            case CommunityEvents.MemberInvited.TYPE -> onMemberInvited(payload);
            case CommunityEvents.JoinRequested.TYPE -> onJoinRequested(payload);
            case PostCreated.TYPE -> onPostCreated(payload);
            case CommentCreated.TYPE -> onCommentCreated(payload);
            case ReactionCreated.TYPE -> onReactionCreated(payload);
            case GraphEvents.FollowCreated.TYPE -> onFollowCreated(payload);
            case GraphEvents.FriendRequestCreated.TYPE -> onFriendRequestCreated(payload);
            case GraphEvents.FriendshipCreated.TYPE -> onFriendshipCreated(payload);
            case MessagingEvents.MessageSent.TYPE -> onMessageSent(payload);
            case MessagingEvents.MessageRequestAccepted.TYPE -> onMessageRequestAccepted(payload);
            default -> log.warn("NotificationEventHandler received an unregistered type {}",
                    event.getEventType());
        }
    }

    // ------------------------------------------------------------------ posts

    /**
     * Mention notifications for a new post.
     *
     * <p>{@code mentionedUserIds} carries only mentions that <b>resolved</b>. A mention the target's privacy
     * settings declined is stored unresolved and is absent here, so it cannot produce a notification the
     * setting was specifically refusing.
     */
    private void onPostCreated(JsonNode payload) {
        UUID postId = uuid(payload, "postId");
        UUID authorId = uuid(payload, "authorId");
        if (postId == null || authorId == null) {
            return;
        }

        for (UUID mentioned : uuids(payload, "mentionedUserIds", MAX_MENTIONS_NOTIFIED)) {
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    mentioned, NotificationCategory.MENTION, authorId, TARGET_POST, postId)));
        }
    }

    // ------------------------------------------------------------------ comments

    private void onCommentCreated(JsonNode payload) {
        UUID commentId = uuid(payload, "commentId");
        UUID postId = uuid(payload, "postId");
        UUID authorId = uuid(payload, "authorId");
        UUID postAuthorId = uuid(payload, "postAuthorId");
        UUID parentAuthorId = uuid(payload, "parentAuthorId");

        if (commentId == null || authorId == null) {
            return;
        }

        // A reply notifies the parent commenter as REPLY. The post author still gets COMMENT, because a reply
        // deep in a thread on their post is something they want to know about — unless they are the parent, in
        // which case the self-check in the service handles it.
        if (parentAuthorId != null) {
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    parentAuthorId, NotificationCategory.REPLY, authorId, TARGET_COMMENT, commentId)));
        }

        if (postAuthorId != null && !postAuthorId.equals(parentAuthorId)) {
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    postAuthorId, NotificationCategory.COMMENT, authorId, TARGET_COMMENT, commentId)));
        }

        for (UUID mentioned : uuids(payload, "mentionedUserIds", MAX_MENTIONS_NOTIFIED)) {
            // Skip anyone already told about this comment for a stronger reason. Two notifications for one
            // comment is the kind of thing that makes people turn notifications off.
            if (mentioned.equals(postAuthorId) || mentioned.equals(parentAuthorId)) {
                continue;
            }
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    mentioned, NotificationCategory.MENTION, authorId, TARGET_COMMENT, commentId)));
        }

        if (postId == null) {
            log.debug("CommentCreated for {} had no postId; comment notifications still sent", commentId);
        }
    }

    // ------------------------------------------------------------------ reactions

    private void onReactionCreated(JsonNode payload) {
        UUID targetId = uuid(payload, "targetId");
        UUID ownerId = uuid(payload, "targetOwnerId");
        UUID actorId = uuid(payload, "actorId");
        String targetType = text(payload, "targetType");

        if (targetId == null || ownerId == null || actorId == null) {
            return;
        }

        safely(() -> notifications.notify(NotificationService.Notify.of(
                ownerId, NotificationCategory.REACTION, actorId,
                targetType == null ? TARGET_POST : targetType, targetId)));
    }

    // ------------------------------------------------------------------ messaging

    /**
     * A message notification per recipient.
     *
     * <p>The target is the <b>conversation</b>, not the message. That is what makes grouping work: twenty messages in
     * one group chat collapse onto one row, because {@code NotificationService} groups by
     * (recipient, category, target) and the target is stable across the conversation. Using the message id would
     * make every message its own group of one, which is the behaviour that gets messaging notifications switched
     * off.
     *
     * <p>{@code recipientIds} is resolved by {@code messaging} at publish time rather than re-derived here, so a
     * member who left between the send and the drain is not notified about a conversation they are no longer in.
     * The event carries no body — see {@link MessagingEvents} — so this cannot leak message content into a
     * notification row that outlives an unsend.
     *
     * <p>A message in a <em>pending</em> message request produces no event at all, so there is nothing to filter
     * here. That filtering deliberately lives in {@code messaging}: putting it here would mean the next consumer of
     * {@code MessageSent} has to remember it.
     */
    private void onMessageSent(JsonNode payload) {
        UUID conversationId = uuid(payload, "conversationId");
        UUID senderId = uuid(payload, "senderId");
        if (conversationId == null || senderId == null) {
            return;
        }

        for (UUID recipientId : uuids(payload, "recipientIds", MAX_MESSAGE_RECIPIENTS_NOTIFIED)) {
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    recipientId, NotificationCategory.MESSAGE, senderId,
                    TARGET_CONVERSATION, conversationId)));
        }
    }

    /**
     * Tells the requester their message request was accepted.
     *
     * <p>One notification, addressed to the requester — the inverse direction from every other category here, where
     * the actor causes and somebody else is told. There is deliberately no counterpart for a decline.
     */
    private void onMessageRequestAccepted(JsonNode payload) {
        UUID requesterId = uuid(payload, "requesterId");
        UUID recipientId = uuid(payload, "recipientId");
        UUID conversationId = uuid(payload, "conversationId");
        if (requesterId == null || recipientId == null || conversationId == null) {
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.of(
                requesterId, NotificationCategory.MESSAGE_REQUEST_ACCEPTED, recipientId,
                TARGET_CONVERSATION, conversationId)));
    }

    // ------------------------------------------------------------------ communities

    /**
     * Tells somebody they have been invited to a community.
     *
     * <p>The target is the <b>community</b> rather than the invitation. A client opening this notification wants
     * the community, and using the invitation id would make the row useless once the invitation is answered — the
     * notification would point at a decided row nobody can act on.
     *
     * <p>The block gate is applied by {@code communities} before an invitation exists, and
     * {@link NotificationService#notify} applies it again here. Two checks, deliberately: the first stops the
     * invitation being created, the second stops any notification reaching a pair that became blocked in between.
     */
    private void onMemberInvited(JsonNode payload) {
        UUID communityId = uuid(payload, "communityId");
        UUID inviterId = uuid(payload, "inviterId");
        UUID inviteeId = uuid(payload, "inviteeId");
        if (communityId == null || inviterId == null || inviteeId == null) {
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.of(
                inviteeId, NotificationCategory.COMMUNITY_INVITE, inviterId,
                TARGET_COMMUNITY, communityId)));
    }

    /**
     * Tells a community's moderators that somebody has asked to join.
     *
     * <p>Fans out to the moderator list the publisher resolved, for the reason given on
     * {@code CommunityEvents.JoinRequested}. The target is the community, so several pending requests do not each
     * need their own row for a client to route them — a moderator taps through to the queue.
     *
     * <p>Note the actor is the applicant and the audience is somebody else entirely, which is the same inversion
     * {@code MESSAGE_REQUEST_ACCEPTED} has. The self-check inside the service means a moderator who asks to join a
     * community they already moderate — which cannot happen, but the check does not know that — is not told about
     * their own request.
     */
    private void onJoinRequested(JsonNode payload) {
        UUID communityId = uuid(payload, "communityId");
        UUID applicantId = uuid(payload, "userId");
        if (communityId == null || applicantId == null) {
            return;
        }
        for (UUID moderatorId : uuids(payload, "moderatorIds", MAX_MODERATORS_NOTIFIED)) {
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    moderatorId, NotificationCategory.COMMUNITY_JOIN_REQUEST, applicantId,
                    TARGET_COMMUNITY, communityId)));
        }
    }

    // ------------------------------------------------------------------ graph

    private void onFollowCreated(JsonNode payload) {
        UUID followerId = uuid(payload, "followerId");
        UUID followeeId = uuid(payload, "followeeId");
        boolean pending = payload.path("pending").asBoolean(false);

        if (followerId == null || followeeId == null) {
            return;
        }

        NotificationCategory category = pending
                ? NotificationCategory.FOLLOW_REQUEST
                : NotificationCategory.FOLLOW;

        safely(() -> notifications.notify(NotificationService.Notify.of(
                followeeId, category, followerId, TARGET_USER, followerId)));
    }

    private void onFriendRequestCreated(JsonNode payload) {
        UUID requesterId = uuid(payload, "requesterId");
        UUID addresseeId = uuid(payload, "addresseeId");
        if (requesterId == null || addresseeId == null) {
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.of(
                addresseeId, NotificationCategory.FRIEND_REQUEST, requesterId, TARGET_USER,
                requesterId)));
    }

    /** Notifies the requester that their request was accepted. The accepter needs no telling. */
    private void onFriendshipCreated(JsonNode payload) {
        UUID requesterId = uuid(payload, "requesterId");
        UUID accepterId = uuid(payload, "accepterId");
        if (requesterId == null || accepterId == null) {
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.of(
                requesterId, NotificationCategory.FRIEND_ACCEPTED, accepterId, TARGET_USER, accepterId)));
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Runs one notification, absorbing its failure.
     *
     * <p>This only works because {@code NotificationService.notify} runs in its own transaction. Catching an
     * exception thrown inside the <em>caller's</em> transaction does not un-mark that transaction for rollback;
     * the {@code catch} appears to succeed and the commit then fails with
     * {@code UnexpectedRollbackException}. The first version of this class had exactly that bug, and the
     * try/catch made it look handled.
     */
    private void safely(Runnable action) {
        try {
            action.run();
        } catch (RuntimeException e) {
            log.warn("A notification could not be created: {}", e.toString());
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

    private static List<UUID> uuids(JsonNode node, String field, int max) {
        JsonNode array = node.get(field);
        if (array == null || !array.isArray()) {
            return List.of();
        }
        List<UUID> ids = new ArrayList<>();
        for (JsonNode element : array) {
            if (ids.size() >= max) {
                break;
            }
            try {
                ids.add(UUID.fromString(element.asText()));
            } catch (IllegalArgumentException e) {
                // Skip a malformed id rather than failing the batch: one bad element must not cost the
                // other nine their notification.
            }
        }
        return ids;
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }
}
