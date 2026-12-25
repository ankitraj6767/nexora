package com.nexora.notifications.api;

import java.util.Optional;
import java.util.UUID;

/** Recipient-scoped live projection, used by the gateway rather than forwarding stale broker fields. */
public interface NotificationRealtimeRead {
    Optional<Receipt> receipt(UUID recipientId, UUID notificationId);

    /** Null unreadCount means unavailable, not zero. No actor identity or content is in this signal. */
    record Receipt(UUID id, String category, Long unreadCount) {}
}
