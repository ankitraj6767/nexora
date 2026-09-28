package com.nexora.notifications.api;

import java.util.Optional;
import java.util.UUID;

/**
 * Lends {@code notifications} the words a notification is about, for one purpose: honouring the recipient's muted
 * keywords before the notification is raised.
 *
 * <h2>A consumer-declared port</h2>
 * Declared here and implemented by the modules that own the text ({@code posts} for {@code POST},
 * {@code comments} for {@code COMMENT}), the same shape as {@link NotificationPreferenceCheck}. The other direction —
 * {@code notifications} importing {@code posts} or {@code comments} — would close a cycle through
 * {@code media → users → notifications}, and would mean the notification module learned how to read two other
 * modules' tables.
 *
 * <h2>Read, matched, discarded</h2>
 * The text never reaches a notification row, a payload, a log line or an event: {@code NotificationEntity} is
 * ids-only by contract, and the only thing that leaves {@code NotificationService} is the yes/no of the match.
 */
public interface NotificationTextSource {

    /** The notification {@code targetType} this source answers for, e.g. {@code "POST"}. */
    String targetType();

    /**
     * The text of the target, when it still exists. Empty for a deleted or unknown target — in which case there is
     * nothing to match and the notification's own read-time gate decides what the recipient sees.
     */
    Optional<String> textOf(UUID targetId);
}
