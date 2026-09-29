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
    private static final String TARGET_STORY = "STORY";
    private static final String TARGET_EVENT = "EVENT";
    private static final String TARGET_PAGE = "PAGE";
    /**
     * A security alert's target is the outbox event that caused it.
     *
     * <p>Not a product object, which every other target type here is. The reason is the duplicate guard: it keys on
     * (recipient, category, target), so a stable per-account target would make the second alert an account ever
     * receives look like a duplicate of the first and suppress it. The event id is unique per occurrence and
     * identical across a redelivery, which is exactly the property the guard needs.
     */
    private static final String TARGET_SECURITY_EVENT = "SECURITY_EVENT";
    private static final String TARGET_ENFORCEMENT = "ENFORCEMENT";
    private static final String TARGET_APPEAL = "APPEAL";
    /** A data export's target is its {@code privacy_data_request} row: one notification per export. */
    private static final String TARGET_DATA_REQUEST = "DATA_REQUEST";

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

    /**
     * Attendees told about one cancellation or reschedule.
     *
     * <p>Higher than the other bounds here because the notification is genuinely important — somebody planned to be
     * somewhere — so dropping it is worse than for a discretionary category. Still bounded, because a 5000-attendee
     * event must not hold the drain worker's batch open while it writes five thousand rows.
     */
    private static final int MAX_EVENT_ATTENDEES_NOTIFIED = 500;

    /** Page role holders told about one follow. A page's roster is small by construction. */
    private static final int MAX_PAGE_ADMINS_NOTIFIED = 10;

    /** Host plus co-hosts told about one discussion entry: one host and at most twenty co-hosts. */
    static final int MAX_EVENT_HOSTS_NOTIFIED = 21;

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
                CommunityEvents.JoinRequested.TYPE,
                com.nexora.stories.api.StoryEvents.StoryPublished.TYPE,
                com.nexora.events.api.EventEvents.EventInvited.TYPE,
                com.nexora.events.api.EventEvents.EventCancelled.TYPE,
                com.nexora.events.api.EventEvents.EventRescheduled.TYPE,
                com.nexora.events.api.EventEvents.EventReminderDue.TYPE,
                com.nexora.posts.api.PostEvents.EventDiscussionPosted.TYPE,
                com.nexora.posts.api.PostEvents.PostRemovedByCommunity.TYPE,
                com.nexora.pages.api.PageEvents.PageFollowed.TYPE,
                com.nexora.pages.api.PageEvents.VerificationDecided.TYPE,
                com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.TYPE,
                com.nexora.moderation.api.ModerationEvents.EnforcementApplied.TYPE,
                com.nexora.moderation.api.ModerationEvents.EnforcementReversed.TYPE,
                com.nexora.users.api.DataExportEvents.ExportReady.TYPE,
                com.nexora.socialgraph.api.InviteEvents.InviteAccepted.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        switch (event.getEventType()) {
            case CommunityEvents.MemberInvited.TYPE -> onMemberInvited(payload);
            case CommunityEvents.JoinRequested.TYPE -> onJoinRequested(payload);
            case com.nexora.stories.api.StoryEvents.StoryPublished.TYPE -> onStoryPublished(payload);
            case com.nexora.events.api.EventEvents.EventInvited.TYPE -> onEventInvited(payload);
            case com.nexora.events.api.EventEvents.EventCancelled.TYPE -> onEventCancelled(payload);
            case com.nexora.events.api.EventEvents.EventRescheduled.TYPE ->
                    onEventRescheduled(payload);
            case com.nexora.events.api.EventEvents.EventReminderDue.TYPE ->
                    onEventReminderDue(payload);
            case com.nexora.posts.api.PostEvents.EventDiscussionPosted.TYPE ->
                    onEventDiscussionPosted(payload);
            case com.nexora.posts.api.PostEvents.PostRemovedByCommunity.TYPE ->
                    onPostRemovedByCommunity(payload);
            case com.nexora.pages.api.PageEvents.PageFollowed.TYPE -> onPageFollowed(payload);
            case com.nexora.pages.api.PageEvents.VerificationDecided.TYPE ->
                    onVerificationDecided(payload);
            case PostCreated.TYPE -> onPostCreated(payload);
            case CommentCreated.TYPE -> onCommentCreated(payload);
            case ReactionCreated.TYPE -> onReactionCreated(payload);
            case GraphEvents.FollowCreated.TYPE -> onFollowCreated(payload);
            case GraphEvents.FriendRequestCreated.TYPE -> onFriendRequestCreated(payload);
            case GraphEvents.FriendshipCreated.TYPE -> onFriendshipCreated(payload);
            case MessagingEvents.MessageSent.TYPE -> onMessageSent(payload);
            case MessagingEvents.MessageRequestAccepted.TYPE -> onMessageRequestAccepted(payload);
            case com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.TYPE ->
                    onAccountSecurityChanged(event, payload);
            case com.nexora.moderation.api.ModerationEvents.EnforcementApplied.TYPE ->
                    onEnforcementApplied(payload);
            case com.nexora.moderation.api.ModerationEvents.EnforcementReversed.TYPE ->
                    onEnforcementReversed(payload);
            case com.nexora.users.api.DataExportEvents.ExportReady.TYPE -> onDataExportReady(payload);
            case com.nexora.socialgraph.api.InviteEvents.InviteAccepted.TYPE -> onInviteAccepted(payload);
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

    // ------------------------------------------------------------------ stories

    /**
     * Mention notifications for a new story.
     *
     * <p>Same rule as a post: {@code mentionedUserIds} carries only mentions the target's privacy settings
     * <b>allowed</b>, so a refused mention cannot produce the notification the setting was specifically declining.
     *
     * <p>The target is the story, not the author, because a mention notification's job is to open the frame the
     * person was named in — and a story expires, so a notification pointing at the author would outlive the thing it
     * was about. The tray re-evaluates visibility at send time, so an expired story's notification renders as
     * unavailable rather than as a dead link.
     */
    private void onStoryPublished(JsonNode payload) {
        UUID storyId = uuid(payload, "storyId");
        UUID authorId = uuid(payload, "authorId");
        if (storyId == null || authorId == null) {
            return;
        }
        for (UUID mentioned : uuids(payload, "mentionedUserIds", MAX_MENTIONS_NOTIFIED)) {
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    mentioned, NotificationCategory.MENTION, authorId, TARGET_STORY, storyId)));
        }
    }

    // ------------------------------------------------------------------ events

    /**
     * Tells somebody they have been invited to an event.
     *
     * <p>The invitee is the audience and the inviter is the actor, so the two are inverted relative to most
     * categories — the same shape a community invitation has. Not groupable: each invitation is a decision the
     * recipient makes, and {@code events_invite} being unique on (event, invitee) is what bounds the volume.
     */
    private void onEventInvited(JsonNode payload) {
        UUID eventRef = uuid(payload, "eventRef");
        UUID inviterId = uuid(payload, "inviterId");
        UUID inviteeId = uuid(payload, "inviteeId");
        if (eventRef == null || inviterId == null || inviteeId == null) {
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.of(
                inviteeId, NotificationCategory.EVENT_INVITE, inviterId, TARGET_EVENT, eventRef)));
    }

    /**
     * Tells attendees an event was called off.
     *
     * <p>{@code notifyUserIds} is resolved by {@code events} at publish time rather than re-derived here, so somebody
     * who withdrew their RSVP between the publish and the drain is not told about an event they are not attending.
     *
     * <p>The category is {@code EVENT_REMINDER} rather than a dedicated one, deliberately: a cancellation and a
     * reminder are the same promise being kept — the product telling somebody about a commitment it helped them
     * make — and separating them would let a user mute "it was cancelled" while keeping "it starts in an hour".
     */
    private void onEventCancelled(JsonNode payload) {
        notifyEventAudience(payload, "hostId");
    }

    /** Tells attendees an event moved. Same category and same reasoning as a cancellation. */
    private void onEventRescheduled(JsonNode payload) {
        notifyEventAudience(payload, "hostId");
    }

    private void notifyEventAudience(JsonNode payload, String actorField) {
        UUID eventRef = uuid(payload, "eventRef");
        UUID actorId = uuid(payload, actorField);
        if (eventRef == null || actorId == null) {
            return;
        }
        for (UUID recipientId : uuids(payload, "notifyUserIds", MAX_EVENT_ATTENDEES_NOTIFIED)) {
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    recipientId, NotificationCategory.EVENT_REMINDER, actorId, TARGET_EVENT,
                    eventRef)));
        }
    }

    /**
     * A reminder came due.
     *
     * <p>The actor is the recipient themselves, because no account caused this — a clock did. That is unusual and it
     * is the honest encoding: the alternative is naming the host as the actor, which would make the notification read
     * as "the host reminded you", and the host did nothing.
     *
     * <p>{@code NotificationService.notify} skips a notification whose actor is its recipient, so this needs the
     * self-check bypass that critical categories use — see {@code NotificationService}. If that bypass is ever
     * removed, event reminders stop arriving silently, which is why it is named here.
     */
    private void onEventReminderDue(JsonNode payload) {
        UUID eventRef = uuid(payload, "eventRef");
        UUID userId = uuid(payload, "userId");
        if (eventRef == null || userId == null) {
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.system(
                userId, NotificationCategory.EVENT_REMINDER, TARGET_EVENT, eventRef)));
    }

    /**
     * Tells an event's host and co-hosts somebody wrote in its discussion thread.
     *
     * <p>{@code notifyUserIds} is resolved by {@code posts} at write time (host and co-hosts, author excluded). The
     * author is skipped here as well rather than trusted to be absent, and {@code NotificationService.notify}
     * applies the self and block gates a third time — the block gate is the one that matters, because a block
     * placed between the write and the drain is only visible here.
     *
     * <p>The target is the <b>event</b>, so several people writing in one thread group onto one row per host. The
     * entry itself is not named: the row opens the event's discussion, and the entry may be removed by then.
     */
    private void onEventDiscussionPosted(JsonNode payload) {
        UUID eventRef = uuid(payload, "eventRef");
        UUID authorId = uuid(payload, "authorId");
        if (eventRef == null || authorId == null) {
            return;
        }
        for (UUID recipientId : uuids(payload, "notifyUserIds", MAX_EVENT_HOSTS_NOTIFIED)) {
            if (recipientId.equals(authorId)) {
                continue;
            }
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    recipientId, NotificationCategory.EVENT_DISCUSSION, authorId, TARGET_EVENT, eventRef)));
        }
    }

    /**
     * Tells an author their post was removed from a community by its moderators (V1078).
     *
     * <p>{@code COMMUNITY_POST_REMOVED} with no actor ({@code Notify.system}), deliberately: the author learns the
     * community's moderators decided, not which moderator — the event's {@code removedBy} is for audit, and naming them
     * here would put a person's name on the decision the team took. The target is the post, which the author can still
     * open and which says why. A redelivery is caught by the duplicate guard on (recipient, category, target).
     */
    private void onPostRemovedByCommunity(JsonNode payload) {
        UUID postId = uuid(payload, "postId");
        UUID authorId = uuid(payload, "authorId");
        if (postId == null || authorId == null) {
            log.warn("PostRemovedByCommunity with no post or author id; no notification written");
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.system(
                authorId, NotificationCategory.COMMUNITY_POST_REMOVED, TARGET_POST, postId)));
    }

    // ------------------------------------------------------------------ pages

    /**
     * Tells a page's admins somebody followed it.
     *
     * <p>Groupable on the page, so a hundred new followers in a day is one row. Without that, a growing page
     * produces a notification per follower — which is how a page admin comes to mute page notifications, and then
     * misses the one that mattered.
     */
    private void onPageFollowed(JsonNode payload) {
        UUID pageId = uuid(payload, "pageId");
        UUID followerId = uuid(payload, "followerId");
        if (pageId == null || followerId == null) {
            return;
        }
        for (UUID recipientId : uuids(payload, "notifyUserIds", MAX_PAGE_ADMINS_NOTIFIED)) {
            safely(() -> notifications.notify(NotificationService.Notify.of(
                    recipientId, NotificationCategory.PAGE_ACTIVITY, followerId, TARGET_PAGE,
                    pageId)));
        }
    }

    /**
     * Tells the requester their page verification was decided.
     *
     * <p>Addressed to the requester, with no actor — the deciding staff account is deliberately absent from the
     * payload and so cannot be named. A verification decision is the platform's, not an individual reviewer's, and
     * naming the reviewer would put a staff member's identity in front of somebody who may be unhappy with it.
     */
    private void onVerificationDecided(JsonNode payload) {
        UUID pageId = uuid(payload, "pageId");
        UUID requestedBy = uuid(payload, "requestedBy");
        if (pageId == null || requestedBy == null) {
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.system(
                requestedBy, NotificationCategory.PAGE_ACTIVITY, TARGET_PAGE, pageId)));
    }

    // ------------------------------------------------------------------ security

    /**
     * The account holder's own credentials or sessions changed.
     *
     * <p>{@code SECURITY_ALERT}, which bypasses every preference and every per-pair budget — so this is the one
     * category here that cannot be suppressed by anything the recipient or an attacker configures. That is the
     * point of it: the case where it matters is the case where the person did not do the thing.
     *
     * <h2>The target is the outbox row id, and that is load-bearing</h2>
     * Not the account, which would be the obvious choice and is wrong twice over. The duplicate guard in
     * {@code NotificationService} keys on (recipient, category, actor, target): with the account as the target,
     * the <em>second</em> security alert an account ever receives would be suppressed as a duplicate of the
     * first — so a password change followed by a factor removal would show only the password change, losing the
     * half that indicates a takeover in progress. With the event id as the target, every distinct event gets a
     * row and a redelivery of the same event does not.
     *
     * <p>Read from {@link OutboxEvent#getId()} and <b>not</b> from the payload's {@code eventId} field, which is
     * null here. {@code DomainEventPublisher} serialises the record before filling in a generated id, so a
     * publisher that passes null — which every factory in {@code SecurityEvents} does, deliberately, so a call
     * site cannot invent one — leaves {@code "eventId": null} in the JSON while the row itself has a real id.
     * The row id is the one that is stable across a redelivery, which is the property the guard needs.
     *
     * <p>The actor is null, through {@code Notify.system}. Naming one would be a claim we cannot support: if
     * somebody else did this we do not know who they are, and if the owner did it the actor adds nothing. A null
     * actor also bypasses the self-check, which would otherwise drop every alert here for being addressed to its
     * own subject.
     *
     * <p>The {@code kind} is deliberately not branched on. The alert is written for an unrecognised kind too, so
     * a kind added later arrives with generic copy rather than silently not arriving.
     */
    private void onAccountSecurityChanged(OutboxEvent event, JsonNode payload) {
        UUID subjectId = uuid(payload, "subjectUserId");
        UUID eventId = event.getId();
        if (subjectId == null || eventId == null) {
            // Without the event id there is no stable target, so a redelivery would duplicate. Dropping is the
            // safer failure here than writing an unguarded row: the email alert covers the same ground for the
            // password and new-device cases.
            log.warn("AccountSecurityChanged with no subject or event id; no alert written");
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.system(
                subjectId, NotificationCategory.SECURITY_ALERT, TARGET_SECURITY_EVENT, eventId)));
    }

    // ------------------------------------------------------------------ data exports

    /**
     * The recipient's data export is ready.
     *
     * <p>{@code DATA_REQUEST_READY}, addressed to the account holder with no actor ({@code Notify.system}) — they
     * asked for it and nobody else was involved. The target is the data request, so a redelivery is caught by the
     * duplicate guard and a later export gets its own row. The notification opens account settings (see
     * {@code NotificationCopy.path}); it never carries the archive link.
     *
     * <p>The email is not sent from here: {@code users.domain.DataExportReadyMailer} handles the same event and
     * {@link NotificationCategory#hasOwnEmail()} keeps the delivery path from adding a second one.
     *
     * <p>The event type is referenced through its {@code TYPE} constant only, which the compiler inlines — so this
     * adds no {@code notifications -> users} class dependency to close a cycle with {@code users -> notifications}.
     */
    private void onDataExportReady(JsonNode payload) {
        UUID subjectId = uuid(payload, "subjectUserId");
        UUID requestId = uuid(payload, "requestId");
        if (subjectId == null || requestId == null) {
            log.warn("DataExportReady with no subject or request id; no notification written");
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.system(
                subjectId, NotificationCategory.DATA_REQUEST_READY, TARGET_DATA_REQUEST, requestId)));
    }

    // ------------------------------------------------------------------ enforcement

    /**
     * A moderation decision took effect against an account.
     *
     * <p>{@code ENFORCEMENT_NOTICE}, which like a security alert cannot be muted. Somebody whose account has been
     * restricted has to be able to find out, not least because {@code moderation_enforcement.appealable} means
     * there is a window they are entitled to use and it is already running.
     *
     * <p>The target is the <b>enforcement row</b>, not the removed content and not the decision. The content may
     * be gone — that is frequently the action — so a notification pointing at it would be a dead link at the
     * moment it is opened. The enforcement row is the readable notice: what was done, under which published rule,
     * when it lapses, and whether an appeal is open.
     *
     * <p>No actor, for the reason the event's own javadoc gives: the reviewing staff account is absent from the
     * payload and cannot be named. Enforcement is the platform's action, and putting an individual's identity in
     * front of somebody who has just been penalised is how a moderator acquires a personal grievance.
     */
    private void onEnforcementApplied(JsonNode payload) {
        UUID subjectId = uuid(payload, "subjectUserId");
        UUID enforcementId = uuid(payload, "enforcementId");
        if (subjectId == null || enforcementId == null) {
            log.warn("EnforcementApplied with no subject or enforcement id; no notice written");
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.system(
                subjectId, NotificationCategory.ENFORCEMENT_NOTICE, TARGET_ENFORCEMENT, enforcementId)));
    }

    /**
     * A decision was reversed on appeal.
     *
     * <p>Targeted at the <b>decision</b> rather than the enforcement row, which is what keeps it distinct from the
     * notice that announced the decision in the first place. Both are {@code ENFORCEMENT_NOTICE} and both concern
     * the same account, so sharing a target would make the reversal look like a duplicate of the penalty and it
     * would be suppressed — the person would be told they were penalised and never told it was undone.
     */
    private void onEnforcementReversed(JsonNode payload) {
        UUID subjectId = uuid(payload, "subjectUserId");
        UUID decisionId = uuid(payload, "decisionId");
        if (subjectId == null || decisionId == null) {
            log.warn("EnforcementReversed with no subject or decision id; no notice written");
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.system(
                subjectId, NotificationCategory.ENFORCEMENT_NOTICE, TARGET_APPEAL, decisionId)));
    }

    // ------------------------------------------------------------------ graph

    /**
     * Somebody joined through the recipient's invite link.
     *
     * <p>{@code INVITE_ACCEPTED} to the inviter, with the new account as actor and target. The follow the redemption
     * created arrives separately as {@code FollowCreated} and gets its own {@code FOLLOW} / {@code FOLLOW_REQUEST}
     * row — for a private inviter that second row is the one carrying the approve action.
     */
    private void onInviteAccepted(JsonNode payload) {
        UUID inviterId = uuid(payload, "inviterId");
        UUID inviteeId = uuid(payload, "inviteeId");
        if (inviterId == null || inviteeId == null) {
            log.warn("InviteAccepted with no inviter or invitee id; no notification written");
            return;
        }
        safely(() -> notifications.notify(NotificationService.Notify.of(
                inviterId, NotificationCategory.INVITE_ACCEPTED, inviteeId, TARGET_USER, inviteeId)));
    }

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

    /**
     * Tells the addressee, and names the request they have to act on.
     *
     * <h2>The request id goes in the payload, not in {@code targetId}</h2>
     * A friend-request notification is the one tray row that carries an action — accept or decline — and the
     * request id is what those routes take. Without it the row can only link to a profile, so a client has to
     * fetch the whole incoming-request list to turn "somebody asked" into a button that works.
     *
     * <p>The obvious fix is {@code targetType = FRIEND_REQUEST, targetId = requestId}, and it is wrong. Stage 2
     * of {@code notify} suppresses duplicates on
     * {@code (recipient, category, actor, targetId)}, so keying the target on the <em>request</em> rather than
     * the <em>requester</em> makes every request from the same account a distinct row. Cancelling and re-sending
     * deliberately starts no cooldown ({@code FriendRequestService.cancel}: nobody refused the requester, so a
     * month's bar for their own mis-tap would be a punishment with no author) — which means a cancel/resend loop
     * would append tray rows indefinitely, and the account doing it would be the account the recipient is least
     * willing to hear from repeatedly.
     *
     * <p>So the target stays the requester, the duplicate guard keeps working per person, and the id rides in
     * the payload. Ids only, no message text: {@code FriendRequestEntity} carries a 300-character note from the
     * requester, and a notification row outlives the request it describes and lands in the recipient's data
     * export.
     */
    private void onFriendRequestCreated(JsonNode payload) {
        UUID requesterId = uuid(payload, "requesterId");
        UUID addresseeId = uuid(payload, "addresseeId");
        if (requesterId == null || addresseeId == null) {
            return;
        }
        UUID requestId = uuid(payload, "requestId");
        safely(() -> notifications.notify(requestId == null
                // A pre-change event still in the outbox has no requestId. Degrade to a row without the
                // payload rather than dropping the notification, which is what a rolling deploy needs.
                ? NotificationService.Notify.of(
                        addresseeId, NotificationCategory.FRIEND_REQUEST, requesterId, TARGET_USER,
                        requesterId)
                : NotificationService.Notify.withIds(
                        addresseeId, NotificationCategory.FRIEND_REQUEST, requesterId, TARGET_USER,
                        requesterId, java.util.Map.of("requestId", requestId))));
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
