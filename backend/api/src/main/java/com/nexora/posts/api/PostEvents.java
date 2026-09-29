package com.nexora.posts.api;

import com.nexora.platform.event.DomainEvent;
import com.nexora.privacy.api.Audience;

import java.time.Instant;
import java.util.UUID;

/**
 * Post events beyond {@link PostCreated} and {@link PostDeleted}. Schema version 1, ids, enums and flags — never the
 * text ({@code EventPayloadPiiTest}); a consumer that needs the new body reads it through {@code PostAccess} and the
 * privacy gate, as of now rather than as of the edit.
 */
public final class PostEvents {

    private PostEvents() {
    }

    /**
     * Somebody wrote in an event's discussion thread.
     *
     * <p>A discussion entry raises no {@link PostCreated} (it must not fan out into home feeds or the search index,
     * see {@code PostService.create}), so this is the one fact about it other modules hear. Consumed by
     * {@code notifications} to tell the people running the event.
     *
     * <p>The audience is resolved here, at write time, through {@code events.api.EventHosts}, for the reason
     * {@code EventEvents.EventCancelled} resolves its own: a co-host removed between the write and the drain
     * should not be told. The author is already excluded. Blocks are not filtered here — the notification
     * pipeline's block gate is the single place that rule is applied, and applying it at the drain rather than
     * at the write also catches a block placed in between.
     *
     * @param eventRef      the event the thread belongs to (the notification's target and grouping key)
     * @param postId        the entry
     * @param notifyUserIds host and co-hosts, author excluded, bounded by the publisher
     */
    public record EventDiscussionPosted(
            UUID eventId,
            UUID eventRef,
            UUID postId,
            UUID authorId,
            java.util.List<UUID> notifyUserIds,
            Instant occurredAt
    ) implements DomainEvent {
        public static final String TYPE = "posts.EventDiscussionPosted";

        public EventDiscussionPosted {
            notifyUserIds = notifyUserIds == null ? java.util.List.of() : java.util.List.copyOf(notifyUserIds);
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return postId;
        }

        @Override
        public String aggregateType() {
            return "post";
        }

        @Override
        public UUID actorId() {
            return authorId;
        }
    }

    /**
     * A post's body, location or feeling was edited.
     *
     * <p>Named flags rather than a list of field names so a consumer can skip work: a re-index only cares about
     * {@code textChanged}; a moderation re-snapshot about any of them.
     *
     * @param published false for an edit to a still-scheduled or held post, which nobody has seen yet
     */
    public record PostUpdated(
            UUID eventId,
            UUID postId,
            UUID authorId,
            boolean textChanged,
            boolean locationChanged,
            boolean feelingChanged,
            boolean published,
            Instant editedAt,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "posts.PostUpdated";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return postId;
        }

        @Override
        public String aggregateType() {
            return "post";
        }

        @Override
        public UUID actorId() {
            return authorId;
        }
    }

    /**
     * A post's audience changed after publication.
     *
     * <p>{@code newAudience} is the <b>effective</b> audience after the author's visibility ceiling, which is what a
     * consumer must act on. Narrowing ({@code PUBLIC → FRIENDS}) is the case that matters: today hydration re-checks
     * the gate, so nothing leaks, but a timeline row for a reader who is no longer in the audience stays until it is
     * read; this is the event that lets {@code feed} prune it eagerly. Published only when the effective audience
     * actually changed. A {@code CUSTOM} list edit that keeps the audience {@code CUSTOM} is reported with both
     * values {@code CUSTOM}, because membership did change.
     */
    public record PostAudienceChanged(
            UUID eventId,
            UUID postId,
            UUID authorId,
            Audience previousAudience,
            Audience newAudience,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "posts.PostAudienceChanged";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return postId;
        }

        @Override
        public String aggregateType() {
            return "post";
        }

        @Override
        public UUID actorId() {
            return authorId;
        }
    }

    /**
     * The author archived a post (V1060): it is now readable by its author alone, and is not deleted.
     *
     * <p>Consumers treat it as a removal from every derived surface — {@code feed} purges the post's timeline rows,
     * {@code search} drops its document — without the finality of {@link PostDeleted}: {@link PostUnarchived} can
     * follow. Nothing downstream needs to remember it was archived, because {@code PostAccess} and the gate already
     * answer for an archived post exactly as they would for a post the reader may not see.
     */
    public record PostArchived(
            UUID eventId,
            UUID postId,
            UUID authorId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "posts.PostArchived";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return postId;
        }

        @Override
        public String aggregateType() {
            return "post";
        }

        @Override
        public UUID actorId() {
            return authorId;
        }
    }

    /**
     * The author restored an archived post to its audience. {@code search} re-indexes it from the current state.
     * Timelines are not re-filled: a post returning from the archive is back on the author's profile, hashtag and
     * search surfaces, and is not pushed into followers' feeds a second time as though it were new.
     */
    public record PostUnarchived(
            UUID eventId,
            UUID postId,
            UUID authorId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "posts.PostUnarchived";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return postId;
        }

        @Override
        public String aggregateType() {
            return "post";
        }

        @Override
        public UUID actorId() {
            return authorId;
        }
    }

    /**
     * A community moderator removed a published post from the community (V1078): it is now readable by its author
     * alone, who is told it was "removed by community moderators". Not a delete — the author keeps the post.
     *
     * <p>Consumers treat it like {@link PostArchived}: {@code feed} purges the post's timeline rows and {@code search}
     * drops its document; {@code notifications} tells the author ({@code COMMUNITY_POST_REMOVED}) without naming the
     * moderator. Unlike an archive there is no way back for the author, so no un-event follows.
     *
     * <p>Ids and an enum only, per the payload rule above: the moderator's optional note stays in the community's
     * moderation log and never travels in an event.
     *
     * @param removedBy the moderator; the actor for audit, never shown to the author
     * @param reason    {@code CommunityRemovalReason} name
     */
    public record PostRemovedByCommunity(
            UUID eventId,
            UUID postId,
            UUID authorId,
            UUID communityId,
            UUID removedBy,
            String reason,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "posts.PostRemovedByCommunity";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return postId;
        }

        @Override
        public String aggregateType() {
            return "post";
        }

        @Override
        public UUID actorId() {
            return removedBy;
        }
    }

    /**
     * A post was reposted or quoted. The repost is itself a post and also raises {@link PostCreated}; this carries
     * what that event cannot — which post was shared.
     *
     * @param originalPostId the root of a collapsed repost chain, or a quote's immediate parent
     */
    public record PostReposted(
            UUID eventId,
            UUID repostId,
            UUID originalPostId,
            UUID actorId,
            boolean withQuote,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "posts.PostReposted";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return originalPostId;
        }

        @Override
        public String aggregateType() {
            return "post";
        }
    }
}
