package com.nexora.users.api;

import com.nexora.notifications.api.NotificationCategory;

import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * A person's notification choices, resolved.
 *
 * <h2>Critical categories are not representable as "off"</h2>
 * {@link #allows} returns true for {@link NotificationCategory#SECURITY_ALERT} and
 * {@link NotificationCategory#ENFORCEMENT_NOTICE} regardless of what is stored. That is not a filter applied
 * on top of the preferences — the method cannot return false for them, so no stored document and no future
 * endpoint can turn them off.
 *
 * <p>The reason is the case where it matters: somebody who has muted everything still needs to be told their
 * password changed, and the situation in which that is important is the situation in which they did not change
 * it. A preference system that could suppress that would be a feature for whoever stole the account.
 *
 * <h2>Defaults are permissive, and that is a deliberate choice rather than an oversight</h2>
 * A new account gets every category on every channel it has. Defaulting to off would mean a new user hears
 * nothing, concludes the product is empty, and leaves — and the people most harmed by that are the ones with
 * the fewest connections. The volume controls that matter (the per-pair anti-harassment budget, grouping) work
 * regardless of preference and need no opt-in.
 *
 * @param channels  per category, which channels are enabled. A category absent from the map is enabled on
 *                  every channel — absence means "not customised", never "off"
 * @param previewMode what a lock screen may show. {@code SENDER_ONLY} by default, because the content of a
 *                    message on a lock screen is visible to whoever is holding the phone
 * @param quietHoursStart local hour 0–23, or null. Suppresses <em>push</em> only: an in-app notification is
 *                        pulled rather than pushed, so withholding it would lose it rather than delay it
 */
public record NotificationPreferences(
        Map<NotificationCategory, Set<Channel>> channels,
        PreviewMode previewMode,
        Integer quietHoursStart,
        Integer quietHoursEnd
) {

    /**
     * Where a notification can go.
     *
     * <p>{@code IN_APP} is always available. {@code PUSH} and {@code EMAIL} depend on a provider that is not
     * configured — see {@code TODO.md} — so a preference for them is stored and currently affects nothing.
     * Storing it anyway is right: the choice is the user's and should survive until we can honour it, rather
     * than being silently discarded and then defaulting to on when push ships.
     */
    public enum Channel {
        IN_APP, PUSH, EMAIL
    }

    /** How much of a notification may appear on a locked device. */
    public enum PreviewMode {
        /** Sender and content. */
        FULL,
        /** Sender only. The default: content on a lock screen is visible to whoever holds the phone. */
        SENDER_ONLY,
        /** Neither. "Nexora — you have a new notification". */
        GENERIC
    }

    /** The default for an account that has never customised anything. */
    public static NotificationPreferences defaults() {
        return new NotificationPreferences(Map.of(), PreviewMode.SENDER_ONLY, null, null);
    }

    /**
     * Whether a category may be delivered on a channel.
     *
     * <p>Critical categories always may. See the class comment for why this is a property of the method rather
     * than a check somewhere else.
     */
    public boolean allows(NotificationCategory category, Channel channel) {
        if (category.isCritical()) {
            return true;
        }
        Set<Channel> enabled = channels.get(category);
        if (enabled == null) {
            // Absent means "not customised". In-app and push default on — a user who has never opened the settings
            // screen has not asked for silence. Email defaults to the category's own choice, because an inbox
            // flooded with reactions is how people learn to filter every mail we send.
            return channel != Channel.EMAIL || category.isEmailByDefault();
        }
        return enabled.contains(channel);
    }

    /** Whether the category is enabled anywhere at all. The cheap check for the notification write path. */
    public boolean allowsAnywhere(NotificationCategory category) {
        if (category.isCritical()) {
            return true;
        }
        Set<Channel> enabled = channels.get(category);
        return enabled == null || !enabled.isEmpty();
    }

    /**
     * Whether push should be held back right now.
     *
     * <p>Takes the local hour rather than an instant, because quiet hours are a wall-clock preference in the
     * user's own timezone and computing that here would need their zone — which the caller has and this record
     * does not.
     *
     * <p>Handles a window that wraps midnight ({@code 22} to {@code 7}), which is the common case and the one
     * a naive range check gets wrong.
     */
    public boolean isQuietAt(int localHour) {
        if (quietHoursStart == null || quietHoursEnd == null) {
            return false;
        }
        if (quietHoursStart.equals(quietHoursEnd)) {
            // Start equal to end means the whole day, not none of it. A user who sets both to 9 has asked for
            // silence, and reading it as "no quiet hours" would be the opposite of their request.
            return true;
        }
        if (quietHoursStart < quietHoursEnd) {
            return localHour >= quietHoursStart && localHour < quietHoursEnd;
        }
        return localHour >= quietHoursStart || localHour < quietHoursEnd;
    }

    /** Applies a partial change, leaving everything unmentioned alone. */
    public NotificationPreferences with(NotificationCategory category, Set<Channel> enabled) {
        // Not `new EnumMap<>(channels)`: that constructor throws "Specified map is empty" for an empty map that
        // is not itself an EnumMap — which is exactly the map of an account that has never customised
        // anything, so the first preference change every user ever made answered 500.
        Map<NotificationCategory, Set<Channel>> updated = new EnumMap<>(NotificationCategory.class);
        updated.putAll(channels);
        updated.put(category, Set.copyOf(enabled));
        return new NotificationPreferences(Map.copyOf(updated), previewMode, quietHoursStart,
                quietHoursEnd);
    }

    public NotificationPreferences withPreviewMode(PreviewMode mode) {
        return new NotificationPreferences(channels, mode, quietHoursStart, quietHoursEnd);
    }

    public NotificationPreferences withQuietHours(Integer start, Integer end) {
        return new NotificationPreferences(channels, previewMode, start, end);
    }

    /**
     * The categories a client should render a switch for.
     *
     * <p>Excludes the critical ones. A switch that cannot be turned off is worse than no switch: it either
     * lies, or it visibly refuses and makes the user feel the product is ignoring them.
     */
    public static List<NotificationCategory> configurableCategories() {
        return java.util.Arrays.stream(NotificationCategory.values())
                .filter(category -> !category.isCritical())
                .toList();
    }
}
