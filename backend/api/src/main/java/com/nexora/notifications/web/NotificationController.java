package com.nexora.notifications.web;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.domain.NotificationEntity;
import com.nexora.notifications.domain.NotificationService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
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
        REQUESTS(Set.of(NotificationCategory.FRIEND_REQUEST, NotificationCategory.FOLLOW_REQUEST)),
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
     * @param createdAt  also the {@code before} cursor for the next page
     */
    public record NotificationView(
            UUID id,
            String category,
            UUID actorId,
            UUID groupId,
            String targetType,
            UUID targetId,
            boolean read,
            Instant createdAt
    ) {
        static NotificationView of(NotificationEntity n) {
            return new NotificationView(n.getId(), n.getCategory().name(), n.getActorId(),
                    n.getGroupId(), n.getTargetType(), n.getTargetId(), n.isRead(), n.getCreatedAt());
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
