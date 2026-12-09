package com.nexora.notifications.api;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Whether a recipient wants a notification.
 *
 * <h2>Declared here, implemented in {@code users}</h2>
 * The port lives in the module that <em>asks</em> rather than the one that answers, which is the inverse of the
 * usual arrangement in this codebase and is deliberate. {@code notifications} must not depend on {@code users}:
 * it is the module most likely to be extracted, and it should be able to run against any implementation of this
 * one method. Declaring the interface here means the dependency arrow points from {@code users} to
 * {@code notifications}, which is the direction that survives extraction.
 *
 * <h2>One method, two shapes</h2>
 * Deliberately narrow. The notification write path has no business reading preview modes or quiet hours — those
 * belong to whatever eventually renders a push — and a wider interface would put them one autocomplete away on
 * the hottest path in the module.
 *
 * <h2>In-app creation and critical notices fail open</h2>
 * If preferences cannot be read, deliver. The harm of an unwanted notification is annoyance; the harm of a
 * suppressed one is somebody not learning their friend request was accepted, or — in the critical categories —
 * that their password changed. Silence is the more dangerous failure, so it must not be the fallback.
 */
public interface NotificationPreferenceCheck {

    /**
     * Whether an in-app notification may be created.
     *
     * <p>Must return true for {@link NotificationCategory#isCritical()} regardless of stored state, and must do
     * so <b>without reading anything</b> — so that a database failure cannot suppress a security alert.
     */
    boolean allowsInApp(UUID recipientId, NotificationCategory category);

    /**
     * The same question for several recipients, in one read.
     *
     * <p>Needed because one action can notify many people — a post mentioning ten accounts — and asking per
     * recipient turns one write into ten reads.
     *
     * @return an entry for every id passed in. Never a partial map: a missing key on this path becomes a null
     *         check somebody forgets, and the consequence of forgetting is a dropped notification
     */
    Map<UUID, Boolean> allowsInApp(Collection<UUID> recipientIds, NotificationCategory category);

    /**
     * Everything the push and email worker needs to decide and to write one delivery, resolved at send time.
     *
     * <p>Separate from {@link #allowsInApp} on purpose (see the class comment): only the delivery worker calls
     * this, off the request path, so reading quiet hours, a timezone and an address here costs the write path
     * nothing. Resolved at send time rather than when the notification was created, so a person who turns email off
     * or enters quiet hours in the meantime is honoured.
     *
     * <p>Fails open for critical categories, as {@link #allowsInApp} does. Empty means a discretionary
     * outbound preference could not be verified; the worker may retry without contacting a provider.
     */
    Optional<DeliveryProfile> deliveryProfile(UUID recipientId, NotificationCategory category);

    /** Display names for actors, for push and email copy. Missing ids are omitted. */
    Map<UUID, String> displayNames(Collection<UUID> userIds);

    /**
     * @param push         the recipient wants this category by push
     * @param email        … by email
     * @param quietNow     the recipient is inside their quiet hours, in their own timezone
     * @param previewMode  {@code FULL} | {@code SENDER_ONLY} | {@code GENERIC}: how much a lock screen may show
     * @param locale       the recipient's language, for copy
     * @param emailAddress the verified primary address, or null
     */
    record DeliveryProfile(boolean push, boolean email, boolean quietNow, String previewMode, String locale,
                           String emailAddress) {
        @Override
        public String toString() {
            return "DeliveryProfile[push=%s, email=%s, quiet=%s]".formatted(push, email, quietNow);
        }
    }
}
