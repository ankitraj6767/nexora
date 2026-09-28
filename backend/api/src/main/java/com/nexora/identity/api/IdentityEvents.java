package com.nexora.identity.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Events about an account's public identity.
 *
 * <p>Identifiers only, like every payload in the outbox ({@code EventPayloadPiiTest}): a consumer that needs the
 * handle loads it by id, so a replayed or delayed event can never write a stale one.
 */
public final class IdentityEvents {

    private IdentityEvents() {
    }

    /**
     * An account's handle changed.
     *
     * <p>Consumed by search, which re-reads the account and rewrites its people-search document, so the account is
     * findable under its new handle — and no longer under the old one — without waiting for the reconciliation pass.
     */
    public record HandleChanged(UUID eventId, UUID userId, Instant occurredAt) implements DomainEvent {

        public static final String TYPE = "identity.HandleChanged";

        public static HandleChanged of(UUID userId, Instant occurredAt) {
            return new HandleChanged(null, userId, occurredAt);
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

        @Override
        public UUID actorId() {
            return userId;
        }
    }

    // ------------------------------------------------------------------ account lifecycle (EVENT_CATALOG §2.1)
    //
    // Schema version 1. Ids, enums and coarse codes only: no handle, name, address, number or birth date
    // (EventPayloadPiiTest). All published from identity's own choke points — AccountDirectoryService and
    // AccountAdministrationService — so every caller (auth's three registration paths, login reactivation, users'
    // lifecycle, admin's state and role changes) is covered without those modules publishing anything.

    /**
     * An account row was created.
     *
     * @param method  {@code EMAIL} or {@code PHONE} — the first contact channel. OAuth sign-ups provision through
     *                the email path and report {@code EMAIL}
     * @param ageBand the coarse band, never the birth date
     * @param region  the regional-policy region ({@code EU}, {@code IN}, …), which is what a consumer seeding
     *                defaults needs; never the country
     * @param initialState {@code PENDING_VERIFICATION} for email sign-ups, {@code ACTIVE} for phone-first ones
     */
    public record UserRegistered(UUID eventId, UUID userId, String method,
                                 com.nexora.platform.security.NexoraPrincipal.AgeBand ageBand, String region,
                                 com.nexora.platform.security.NexoraPrincipal.AccountState initialState,
                                 Instant occurredAt) implements DomainEvent {
        public static final String TYPE = "identity.UserRegistered";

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

    /** A contact channel was proven: {@code channel} is {@code EMAIL} or {@code PHONE}. */
    public record UserVerified(UUID eventId, UUID userId, String channel, Instant occurredAt) implements DomainEvent {
        public static final String TYPE = "identity.UserVerified";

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
     * The account's state moved.
     *
     * <p>No {@code reason}, although the catalogue lists one: {@code transitionState}'s reason is free text and
     * carries what the owner typed when deactivating or deleting ("owner: …"), which is exactly what must not be
     * persisted in an outbox the deletion saga never reaches. A consumer that needs the why reads it from the
     * owning module.
     */
    public record UserStateChanged(UUID eventId, UUID userId,
                                   com.nexora.platform.security.NexoraPrincipal.AccountState previousState,
                                   com.nexora.platform.security.NexoraPrincipal.AccountState newState,
                                   Instant occurredAt) implements DomainEvent {
        public static final String TYPE = "identity.UserStateChanged";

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
    }

    /**
     * A primary contact changed: {@code channel} {@code EMAIL} or {@code PHONE}. Never the old or new value.
     *
     * @param removed true when a phone number was removed rather than replaced
     */
    public record UserContactChanged(UUID eventId, UUID userId, String channel, boolean removed,
                                     Instant occurredAt) implements DomainEvent {
        public static final String TYPE = "identity.UserContactChanged";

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

    /** A role was granted (or re-granted, replacing the previous grant). */
    public record UserRoleGranted(UUID eventId, UUID userId, com.nexora.platform.security.Role role,
                                  UUID grantedBy, Instant expiresAt, Instant occurredAt) implements DomainEvent {
        public static final String TYPE = "identity.UserRoleGranted";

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
            return grantedBy;
        }
    }

    public record UserRoleRevoked(UUID eventId, UUID userId, com.nexora.platform.security.Role role,
                                  Instant occurredAt) implements DomainEvent {
        public static final String TYPE = "identity.UserRoleRevoked";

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
    }
}
