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
}
