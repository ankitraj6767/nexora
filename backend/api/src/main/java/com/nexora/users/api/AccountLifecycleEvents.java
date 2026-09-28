package com.nexora.users.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Account lifecycle events owned by {@code users}, which runs the deletion request and its grace period.
 *
 * <p>Catalogued under identity in {@code EVENT_CATALOG.md} §2.1; published here because the request row, its id and
 * its grace end are this module's. The state change it causes is separately {@code identity.UserStateChanged}.
 */
public final class AccountLifecycleEvents {

    private AccountLifecycleEvents() {
    }

    /**
     * The owner asked for their account to be deleted. The account is {@code DELETION_PENDING} from now and is
     * erased at {@code graceEndsAt} unless the owner cancels. No reason: the owner's typed reason is free text.
     *
     * @param requestId the {@code privacy_data_request} row
     */
    public record UserDeletionRequested(
            UUID eventId,
            UUID userId,
            UUID requestId,
            Instant graceEndsAt,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "users.UserDeletionRequested";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return userId;
        }

        @Override
        public String aggregateType() {
            return "account";
        }

        @Override
        public UUID actorId() {
            return userId;
        }
    }

    /**
     * The deletion saga finished: every participant ran, the account was sealed into its tombstone, and the request
     * is terminal. Published by {@code AccountDeletionWorker} in the same transaction that marks the request
     * {@code COMPLETED} / {@code PARTIALLY_FULFILLED}, so the event exists exactly when the row says the deletion is
     * done.
     *
     * <p>Identifiers only. {@code userId} now resolves to nothing — that is the point: a consumer uses it to purge
     * its own rows keyed by the id, never to look the account up. The catalogue's {@code pseudonymId} is not carried:
     * it is derived inside {@code identity}'s tombstone writer and {@code AccountTombstone.seal} does not return it,
     * so a consumer that needs it asks the tombstone rather than trusting a copy in the outbox.
     *
     * @param requestId the {@code privacy_data_request} row the deletion ran for
     * @param partial   true when something was retained ({@code PARTIALLY_FULFILLED}); the retention list itself
     *                  stays on the tombstone and the request row, not in the payload
     */
    public record UserDeleted(
            UUID eventId,
            UUID userId,
            UUID requestId,
            boolean partial,
            Instant completedAt,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "users.UserDeleted";

        public static UserDeleted of(UUID userId, UUID requestId, boolean partial, Instant completedAt) {
            return new UserDeleted(null, userId, requestId, partial, completedAt, completedAt);
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return userId;
        }

        @Override
        public String aggregateType() {
            return "account";
        }

        /** System: the saga ran on a schedule. The owner's own act is {@link UserDeletionRequested}. */
        @Override
        public UUID actorId() {
            return null;
        }
    }
}
