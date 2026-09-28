package com.nexora.users.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Events about a person's own data export.
 *
 * <h2>Why an event and not a call</h2>
 * {@code DataExportWorker} marks an export ready in a short write transaction; telling the person (an email and an
 * in-app notification) must not be able to fail or delay that write, and must not be lost if the process dies right
 * after it. Publishing to the outbox in the same transaction gives both: the event is durable exactly when the
 * archive is recorded as ready, and the drain worker delivers it afterwards with retries.
 *
 * <h2>The payload carries no capability</h2>
 * No object key, no signed URL, no manifest hash. A download link is minted per request, after a password
 * confirmation, and lives fifteen minutes ({@code AccountLifecycleService.downloadExport}); an event payload lives
 * in the outbox, the dead-letter table and logs, and a notification row is itself included in the next export. The
 * consumers link to the settings page where the person downloads it.
 */
public final class DataExportEvents {

    private DataExportEvents() {
    }

    /**
     * An export archive finished and can be downloaded until {@code availableUntil}.
     *
     * @param subjectUserId  the account the export belongs to, and the only recipient
     * @param requestId      the {@code privacy_data_request} row, so a redelivery is recognisable
     * @param availableUntil when the archive is deleted
     */
    public record ExportReady(
            UUID eventId,
            UUID subjectUserId,
            UUID requestId,
            Instant availableUntil,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "users.DataExportReady";

        public static ExportReady of(UUID subjectUserId, UUID requestId, Instant availableUntil, Instant now) {
            return new ExportReady(null, subjectUserId, requestId, availableUntil, now);
        }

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
            return "data-request";
        }

        /** The account holder: they asked for it, and no staff member or other account is involved. */
        @Override
        public UUID actorId() {
            return subjectUserId;
        }
    }
}
