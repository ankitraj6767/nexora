package com.nexora.pages.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * The domain events {@code pages} publishes.
 *
 * <p>No event carries a page's name, description or contact details. Outbox rows are durable, are copied into
 * logs and dead-letter tables, and outlive the row they describe — a contact address captured here would survive
 * the page removing it. A consumer that needs current state loads it through {@link PageAccess}.
 */
public final class PageEvents {

    private PageEvents() {
    }

    /**
     * A page became publicly visible.
     *
     * <p>Raised on the {@code DRAFT → PUBLISHED} transition rather than on creation, because that is the moment a
     * page becomes indexable and recommendable. Creating a page is private; publishing one is the act with
     * consequences outside this module.
     */
    public record PagePublished(
            UUID eventId,
            UUID pageId,
            UUID ownerUserId,
            String category,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "pages.PagePublished";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return pageId;
        }

        @Override
        public String aggregateType() {
            return "page";
        }

        @Override
        public UUID actorId() {
            return ownerUserId;
        }
    }

    /**
     * A page stopped being publicly visible: unpublished, or deleted.
     *
     * <p>One event for both, distinguished by {@code deleted}, because every consumer does the same work — drop
     * it from the index and from any recommendation candidate set. Two events would be two chances to handle only
     * one.
     */
    public record PageWithdrawn(
            UUID eventId,
            UUID pageId,
            UUID ownerUserId,
            boolean deleted,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "pages.PageWithdrawn";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return pageId;
        }

        @Override
        public String aggregateType() {
            return "page";
        }

        @Override
        public UUID actorId() {
            return ownerUserId;
        }
    }

    /**
     * Somebody followed a page.
     *
     * <p>Consumed to notify the page's role holders, which is the {@code PAGE_ACTIVITY} notification category.
     * The audience is resolved by this module at publish time rather than by the consumer, for the same reason
     * {@code CommunityEvents.JoinRequested} resolves its moderator list: a role revoked between the publish and
     * the drain should not produce a notification to somebody who no longer administers the page.
     *
     * @param notifyUserIds the page's role holders, bounded by the publisher
     */
    public record PageFollowed(
            UUID eventId,
            UUID pageId,
            UUID followerId,
            java.util.List<UUID> notifyUserIds,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "pages.PageFollowed";

        public PageFollowed {
            notifyUserIds = notifyUserIds == null ? java.util.List.of() : java.util.List.copyOf(notifyUserIds);
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return pageId;
        }

        @Override
        public String aggregateType() {
            return "page";
        }

        @Override
        public UUID actorId() {
            return followerId;
        }
    }

    /**
     * A verification request was decided.
     *
     * <p>Consumed to tell the requester. Carries no decision note: the note is read from the request through the
     * authorization check, rather than travelling in a payload that outlives it and lands in a log.
     */
    public record VerificationDecided(
            UUID eventId,
            UUID pageId,
            UUID requestId,
            UUID requestedBy,
            boolean approved,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "pages.VerificationDecided";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return requestId;
        }

        @Override
        public String aggregateType() {
            return "page_verification_request";
        }

        /** The requester, who is the audience rather than the actor. The deciding staff account is not named. */
        @Override
        public UUID actorId() {
            return requestedBy;
        }
    }
}
