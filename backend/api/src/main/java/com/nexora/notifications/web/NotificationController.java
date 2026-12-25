package com.nexora.notifications.web;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.domain.NotificationEntity;
import com.nexora.notifications.domain.NotificationService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The notification tray.
 *
 * <h2>Own-account only, with no override</h2>
 * There is no permission to read somebody else's notifications, not even for staff. A tray is a list of who
 * interacted with a person and when; it is one of the most revealing objects in the product, and a support
 * agent troubleshooting "I didn't get a notification" does not need to read the contents to do it.
 *
 * <h2>These are in-app notifications only</h2>
 * No push, no email. There is no provider configured and no device-token endpoint, so nothing here is
 * delivered anywhere except to a client that asks. Saying so plainly matters more than the feature would:
 * a client author could reasonably assume a notifications API implies push.
 */
@RestController
@RequestMapping("/api/v1/notifications")
public class NotificationController {

    private static final Logger log = LoggerFactory.getLogger(NotificationController.class);

    /**
     * Reads the {@code payload} column only.
     *
     * <p>A private, default-configured instance rather than the injected application mapper: this parses a value
     * this application wrote, and it must not inherit serialisation settings tuned for the request/response
     * surface. It is also used from a static method on a nested record, which cannot reach an injected field.
     */
    private static final ObjectMapper PAYLOAD_READER = new ObjectMapper();

    private final NotificationService notifications;

    public NotificationController(NotificationService notifications) {
        this.notifications = notifications;
    }

    /**
     * The tray, newest first.
     *
     * @param tab optional filter. {@code MENTIONS} and {@code REQUESTS} are the product's tabs, mapped here
     *            rather than making clients enumerate categories — the mapping is a product decision and it
     *            belongs on this side of the API
     */
    @GetMapping
    @RequiresPermission(Permission.NOTIFICATIONS_READ_OWN)
    public List<NotificationView> list(
            @RequestParam(name = "tab", required = false) Tab tab,
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {

        var categories = tab == null ? Set.<NotificationCategory>of() : tab.categories();
        return notifications.list(CurrentPrincipal.require(), categories, before, limit).stream()
                .map(NotificationView::of)
                .toList();
    }

    /** Stable, recipient-bound cursor paging; the legacy array route remains available. */
    @GetMapping("/page")
    @RequiresPermission(Permission.NOTIFICATIONS_READ_OWN)
    public Page<NotificationView> notificationPage(
            @RequestParam(name = "tab", required = false) Tab tab,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        var categories = tab == null ? Set.<NotificationCategory>of() : tab.categories();
        return notifications.listPage(CurrentPrincipal.require(), categories, cursor, limit)
                .map(NotificationView::of);
    }

    /** Unread count for the badge. */
    @GetMapping("/unread-count")
    @RequiresPermission(Permission.NOTIFICATIONS_READ_OWN)
    public UnreadResponse unreadCount() {
        return new UnreadResponse(notifications.unreadCount(CurrentPrincipal.require()));
    }

    /**
     * Group detail, for "Ankit and 14 others reacted".
     *
     * <p>Returns actor ids; the client hydrates names through the profiles API, as everywhere else.
     */
    @GetMapping("/groups/{groupId}")
    @RequiresPermission(Permission.NOTIFICATIONS_READ_OWN)
    public GroupView group(@PathVariable UUID groupId) {
        return notifications.group(CurrentPrincipal.require(), groupId)
                .map(group -> new GroupView(group.id(), group.category().name(), group.targetType(),
                        group.targetId(), group.actorCount(), group.recentActorIds(), group.lastAt()))
                .orElseThrow(() -> com.nexora.platform.error.NexoraException.notFound(
                        com.nexora.platform.error.ErrorCode.NOTIFICATION_NOT_FOUND));
    }

    /** Marks one notification read and opened. */
    @PostMapping("/{notificationId}/read")
    @RequiresPermission(Permission.NOTIFICATIONS_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void markRead(@PathVariable UUID notificationId) {
        notifications.markRead(CurrentPrincipal.require(), notificationId);
    }

    /** Marks the whole tray read. Returns how many were unread, so the client can confirm. */
    @PostMapping("/read-all")
    @RequiresPermission(Permission.NOTIFICATIONS_WRITE_OWN)
    public MarkAllResponse markAllRead() {
        return new MarkAllResponse(notifications.markAllRead(CurrentPrincipal.require()));
    }

    // ------------------------------------------------------------------ payloads

    /**
     * The tray's tabs.
     *
     * <p>{@code SECURITY} deliberately contains only categories the user cannot turn off, so the tab is always
     * trustworthy: if something appears there, it was not filtered by any preference.
     */
    public enum Tab {
        MENTIONS(Set.of(NotificationCategory.MENTION)),
        REQUESTS(Set.of(NotificationCategory.FRIEND_REQUEST, NotificationCategory.FOLLOW_REQUEST,
                NotificationCategory.COMMUNITY_INVITE, NotificationCategory.COMMUNITY_JOIN_REQUEST)),
        SECURITY(Set.of(NotificationCategory.SECURITY_ALERT, NotificationCategory.ENFORCEMENT_NOTICE));

        private final Set<NotificationCategory> categories;

        Tab(Set<NotificationCategory> categories) {
            this.categories = categories;
        }

        Set<NotificationCategory> categories() {
            return categories;
        }
    }

    /**
     * @param actorId    null for a system notification, which is a real distinction rather than missing data
     * @param groupId    set when several actors are collapsed; fetch the group for the count
     * @param payload    related ids, or null. See {@link #payloadOf}
     * @param createdAt  also the {@code before} cursor for the next page
     */
    public record NotificationView(
            UUID id,
            String category,
            UUID actorId,
            UUID groupId,
            String targetType,
            UUID targetId,
            Map<String, String> payload,
            boolean read,
            Instant createdAt
    ) {
        static NotificationView of(NotificationEntity n) {
            return new NotificationView(n.getId(), n.getCategory().name(), n.getActorId(),
                    n.getGroupId(), n.getTargetType(), n.getTargetId(), payloadOf(n), n.isRead(),
                    n.getCreatedAt());
        }

        /**
         * The row's related ids, flattened to a string map.
         *
         * <h2>Why this is exposed at all</h2>
         * A {@code FRIEND_REQUEST} row is the one tray entry that carries an action, and accept/decline take a
         * request id that deliberately is <b>not</b> the {@code targetId} — the target is the requester, so that
         * duplicate suppression counts per person rather than per request. Without the payload on the wire a
         * client can only link the row to a profile, and has to fetch the whole incoming-request list to render
         * a button that works.
         *
         * <h2>Why a flat string map rather than a passthrough of the JSON</h2>
         * Returning the parsed tree would let anything that ever writes this column reach a client verbatim,
         * and the column's contract — ids and counts, never text — is enforced by convention at the write site.
         * Flattening to one level of scalars means a nested object or an array cannot appear here even if
         * something writes one, so a future writer that ignores the contract produces a missing field rather
         * than a leak of post text into a tray row that outlives the post.
         *
         * <p>Null, not an empty map, when the column is null: "this row has no payload" and "this row has an
         * empty payload" would otherwise be the same thing on the wire, and only the first is ever true.
         *
         * <p>A malformed value yields null rather than a 500. This is a read of the whole tray — one bad row
         * must not cost the recipient every other notification on the page.
         */
        private static Map<String, String> payloadOf(NotificationEntity n) {
            String raw = n.getPayload();
            if (raw == null || raw.isBlank()) {
                return null;
            }
            try {
                JsonNode tree = PAYLOAD_READER.readTree(raw);
                if (!tree.isObject()) {
                    return null;
                }
                Map<String, String> flat = new LinkedHashMap<>();
                tree.properties().stream()
                        .filter(e -> e.getValue().isValueNode() && !e.getValue().isNull())
                        .forEach(e -> flat.put(e.getKey(), e.getValue().asText()));
                return flat.isEmpty() ? null : flat;
            } catch (JsonProcessingException e) {
                log.warn("Notification {} has an unreadable payload; omitting it from the view", n.getId());
                return null;
            }
        }
    }

    /**
     * @param actorCount     total distinct actors, which can exceed {@code recentActorIds}
     * @param recentActorIds up to three, newest first
     */
    public record GroupView(
            UUID id,
            String category,
            String targetType,
            UUID targetId,
            int actorCount,
            List<UUID> recentActorIds,
            Instant lastAt
    ) {
    }

    public record UnreadResponse(long unread) {
    }

    public record MarkAllResponse(int marked) {
    }
}
