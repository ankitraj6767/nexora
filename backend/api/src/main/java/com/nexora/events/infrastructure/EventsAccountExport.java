package com.nexora.events.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the events the account hosts, the ones it answered, and the invitations it received.
 *
 * <h2>The roster of the account's own events is not exported</h2>
 * A host sees the roster in the product, so exporting it would disclose nothing new — and it is still omitted,
 * because every row is a statement about where a third party said they would be at a particular time. The product
 * shows it inside a screen that a host has to open; an archive puts it in a file that gets forwarded. That is a
 * meaningful difference and it is the reason the omission is declared rather than assumed.
 *
 * <p>What is exported is the account's own attendance, which is the same information from the other side and is
 * unambiguously about them.
 */
@Component
public class EventsAccountExport implements AccountExport {

    private static final List<String> HOSTED_COLUMNS = List.of(
            "id", "community_id", "page_id", "title", "description", "visibility",
            "cover_media_id", "starts_at", "ends_at", "timezone", "is_online", "online_url",
            "location_name", "location_lat", "location_lon", "going_count", "interested_count",
            "state", "cancel_reason", "created_at");

    private static final List<String> ATTENDANCE_COLUMNS = List.of(
            "event_id", "status", "created_at", "updated_at");

    private static final List<String> INVITE_COLUMNS = List.of(
            "event_id", "inviter_id", "created_at");

    private static final List<String> REMINDER_COLUMNS = List.of(
            "event_id", "lead_minutes", "due_at", "sent_at");

    private final TableExporter exporter;

    public EventsAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "events";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "events_event", HOSTED_COLUMNS,
                "events_attendee", ATTENDANCE_COLUMNS,
                "events_invite", INVITE_COLUMNS,
                "events_reminder", REMINDER_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset hosted = sink.dataset("events_hosted",
                "Events you organised",
                "Every event you created, when and where it was, and how many people said they were coming.");
        exporter.exportBy("events_event", HOSTED_COLUMNS, "host_id", userId, "starts_at", hosted::row);

        Dataset attendance = sink.dataset("events_attendance",
                "Events you answered",
                "Events you said you were going to, interested in, or not going to, and when you answered.");
        exporter.exportBy("events_attendee", ATTENDANCE_COLUMNS, "user_id", userId, "created_at",
                attendance::row);

        Dataset received = sink.dataset("events_invitations",
                "Invitations you received",
                "Events you were invited to and who invited you.");
        exporter.exportBy("events_invite", INVITE_COLUMNS, "invitee_id", userId, "created_at",
                received::row);

        Dataset reminders = sink.dataset("events_reminders",
                "Reminders we set for you",
                "Reminders scheduled for events you were attending, and whether we sent them.");
        exporter.exportBy("events_reminder", REMINDER_COLUMNS, "user_id", userId, "due_at",
                reminders::row);

        sink.omit("Who was coming to the events you organised",
                "Each row would say where somebody else planned to be at a particular time. You can see the "
                        + "list on the event itself; an export is a file that travels.");
    }
}
