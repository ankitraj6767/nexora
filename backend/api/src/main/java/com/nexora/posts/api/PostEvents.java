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
