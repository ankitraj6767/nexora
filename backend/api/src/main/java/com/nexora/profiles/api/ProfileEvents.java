package com.nexora.profiles.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Events owned by {@code profiles}. Schema version 1, ids and field <em>names</em> only.
 */
public final class ProfileEvents {

    private ProfileEvents() {
    }

    /**
     * The owner changed one or more profile fields.
     *
     * <p>Carries which fields changed and never what they changed to or from. A bio, a location or a display name
     * is exactly the user text {@code EventPayloadPiiTest} keeps out of the outbox: the outbox is not reached by the
     * deletion saga, so a copy of the old bio in a payload would outlive the account. A consumer that needs the
     * value reloads it through {@link ProfileDirectory}, as of now rather than as of the edit — which is also what
     * makes a replayed or late event harmless.
     *
     * <p>Published only when something actually changed. A PATCH that re-sends the current values publishes
     * nothing, so a client that saves the whole form on every keystroke does not flood the outbox.
     *
     * @param changedFields the {@code PATCH /users/me/profile} field names that differ from before, in a stable
     *                      order: {@code displayName}, {@code bio}, {@code pronouns}, {@code location},
     *                      {@code website}, {@code workplace}, {@code education}, {@code avatar}, {@code cover},
     *                      {@code links}, {@code showBirthYear} (the last two since V1074)
     */
    public record ProfileUpdated(
            UUID eventId,
            UUID userId,
            List<String> changedFields,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "profiles.ProfileUpdated";

        /** The fields that change what people-search indexes (see {@code SearchIndexer.indexUser}). */
        public static final java.util.Set<String> SEARCHABLE_FIELDS = java.util.Set.of("displayName", "bio");

        public ProfileUpdated {
            changedFields = changedFields == null ? List.of() : List.copyOf(changedFields);
        }

        public static ProfileUpdated of(UUID userId, List<String> changedFields, Instant at) {
            return new ProfileUpdated(null, userId, changedFields, at);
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
            return "profile";
        }

        @Override
        public UUID actorId() {
            return userId;
        }
    }
}
