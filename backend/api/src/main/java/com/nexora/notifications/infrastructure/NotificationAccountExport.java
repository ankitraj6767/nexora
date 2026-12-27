package com.nexora.notifications.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the notifications the account received.
 *
 * <p>{@code payload} is a {@code jsonb} column and is exported as embedded JSON rather than a string containing
 * JSON — see {@code ExportArchiveBuilder#normalise}. It holds the rendered detail of each notification, which is
 * what makes the row readable: without it a person gets a category and two identifiers.
 *
 * <p>Device tokens are not exported and never will be. A push token is a bearer credential for sending to somebody's
 * handset, and it is the one column in this module where disclosure has a direct abuse path. It is also, today,
 * a table nothing writes — there is no push provider — but the omission is stated for when there is, rather than
 * left to be noticed later.
 *
 * <p>{@code notifications_notification} is partitioned {@code RANGE(created_at)} monthly, so a query on
 * {@code recipient_id} touches every partition. That is acceptable here and would not be on a request path: an
 * export runs at most once per account per thirty days, and the number of live partitions is bounded by the
 * retention policy rather than by how long the platform has existed.
 */
@Component
public class NotificationAccountExport implements AccountExport {

    private static final List<String> NOTIFICATION_COLUMNS = List.of(
            "id", "category", "actor_id", "group_id", "target_type", "target_id", "payload",
            "read_at", "opened_at", "created_at");

    private static final List<String> GROUP_COLUMNS = List.of(
            "id", "category", "target_type", "target_id", "actor_count", "read_at",
            "first_at", "last_at");

    private final TableExporter exporter;
    private final NotificationGroupStore groupStore;
    private final SocialGraph graph;

    public NotificationAccountExport(TableExporter exporter, NotificationGroupStore groupStore, SocialGraph graph) {
        this.exporter = exporter;
        this.groupStore = groupStore;
        this.graph = graph;
    }

    @Override
    public String participantName() {
        return "notifications";
    }

    @Override
    public int order() {
        return ORDER_HISTORY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "notifications_notification", NOTIFICATION_COLUMNS,
                "notifications_group", GROUP_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset notifications = sink.dataset("notifications_received",
                "Notifications you received",
                "Every notification we sent you in the app, what it was about, and whether you read "
                        + "and opened it.");
        exporter.exportBy("notifications_notification", NOTIFICATION_COLUMNS, "recipient_id", userId,
                "created_at", notifications::row);

        Dataset groups = sink.dataset("notifications_grouped",
                "Grouped notifications",
                "Where several people did the same thing to one of your posts, the collapsed row we "
                        + "showed you instead of one per person.");
        var snapshot = graph.blockSnapshot(userId);
        if (snapshot != null && snapshot.complete()) {
            groupStore.exportVisibleComplete(userId, snapshot.accountIds(), groups::row);
            if (!snapshot.equals(graph.blockSnapshot(userId))) {
                throw new IllegalStateException("Notification group visibility changed during export");
            }
        }
        sink.omit("Unproven grouped notification details and contributor identifiers",
                "Older or inconsistent group totals cannot be reconstructed accurately. Current blocked "
                        + "contributors are excluded; if the current block set cannot be verified, grouped "
                        + "details are omitted. The base received records remain included.");

        sink.omit("Push notification tokens for your devices",
                "A push token lets whoever holds it send notifications to your handset. It is a "
                        + "credential, not a record about you.");
    }
}
