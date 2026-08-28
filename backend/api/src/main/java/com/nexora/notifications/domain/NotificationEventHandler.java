package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.comments.api.CommentCreated;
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
 * <h2>One handler, six event types</h2>
 * Rather than six classes differing by one line. {@link DomainEventHandler#handles()} is a declared set
 * precisely so this is possible, and the alternative — a class per event — would spread one policy (who gets
 * told about what) across six files where it could drift.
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

    /**
     * Mentions honoured per post or comment.
     *
     * <p>A body can name many accounts, and mention-spam is a real pattern: list thirty handles and thirty
     * people are pinged by one write. The extractor already caps resolved mentions; this is a second bound at
     * the notification layer, because the two limits protect different things — one bounds the stored spans,
     * this bounds how many people one action can reach.
     */
    private static final int MAX_MENTIONS_NOTIFIED = 10;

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
                GraphEvents.FriendshipCreated.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        switch (event.getEventType()) {
            case PostCreated.TYPE -> onPostCreated(payload);
            case CommentCreated.TYPE -> onCommentCreated(payload);
            case ReactionCreated.TYPE -> onReactionCreated(payload);
            case GraphEvents.FollowCreated.TYPE -> onFollowCreated(payload);
            case GraphEvents.FriendRequestCreated.TYPE -> onFriendRequestCreated(payload);
            case GraphEvents.FriendshipCreated.TYPE -> onFriendshipCreated(payload);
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
