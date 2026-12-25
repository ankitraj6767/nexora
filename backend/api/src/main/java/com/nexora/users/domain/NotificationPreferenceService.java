package com.nexora.users.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.users.api.NotificationPreferences;
import com.nexora.users.infrastructure.NotificationSettingStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Reading and changing notification preferences, and answering the notification path's question.
 *
 * <p>Implements {@link NotificationPreferenceCheck}, which is how {@code notifications} asks whether it may
 * deliver something without knowing that a preference document exists. That port is deliberately one method:
 * the notification write path should not be able to read preview modes or quiet hours, because it has no
 * business with either and a wider interface is a wider blast radius on the hottest path in the module.
 *
 * <h2>In-app creation and critical notices fail open</h2>
 * If preferences cannot be read, the notification is delivered. That is the opposite of the choice made for
 * restriction checks, and for a reason: the harm of an unwanted notification is annoyance, and the harm of a
 * suppressed one is somebody missing that their friend request was accepted — or, in the critical categories,
 * that their password changed. Silence is the more dangerous failure here, so it is not the default.
 */
@Service
public class NotificationPreferenceService implements NotificationPreferenceCheck {

    private static final Logger log = LoggerFactory.getLogger(NotificationPreferenceService.class);

    private final NotificationSettingStore store;
    private final Clock clock;
    private final com.nexora.identity.api.AccountDirectory accounts;
    private final com.nexora.platform.outbound.PushGateway push;
    private final boolean emailAvailable;

    public NotificationPreferenceService(NotificationSettingStore store, Clock clock,
                                         com.nexora.identity.api.AccountDirectory accounts,
                                         com.nexora.platform.outbound.PushGateway push,
                                         com.nexora.platform.config.NexoraProperties properties) {
        this.store = store;
        this.clock = clock;
        this.accounts = accounts;
        this.push = push;
        // The log provider "delivers" to the application log; that is not an email channel anybody can rely on.
        this.emailAvailable = !"log".equalsIgnoreCase(properties.providers().mail());
    }

    /** Whether email notifications can actually be delivered in this deployment. */
    public boolean emailAvailable() {
        return emailAvailable;
    }

    public boolean pushAvailable() {
        return push.available();
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.Optional<DeliveryProfile> deliveryProfile(UUID recipientId, NotificationCategory category) {
        java.util.Optional<NotificationPreferences> verified;
        if (category.isCritical()) {
            try {
                verified = java.util.Optional.of(store.load(recipientId));
            } catch (RuntimeException e) {
                log.warn("Using default preferences for critical delivery ({})", e.getClass().getSimpleName());
                verified = java.util.Optional.of(NotificationPreferences.defaults());
            }
        } else {
            verified = store.loadForDelivery(recipientId);
        }
        if (verified.isEmpty()) return java.util.Optional.empty();
        NotificationPreferences preferences = verified.orElseThrow();
        var account = accounts.findById(recipientId).orElse(null);
        String locale = account == null ? "en" : account.locale();
        String address = accounts.primaryEmailAddress(recipientId).orElse(null);
        boolean quiet = false;
        if (account != null && !category.isCritical()) {
            try {
                int hour = java.time.ZonedDateTime.now(clock.withZone(java.time.ZoneId.of(account.timezone())))
                        .getHour();
                quiet = preferences.isQuietAt(hour);
            } catch (java.time.DateTimeException e) {
                quiet = false;
            }
        }
        return java.util.Optional.of(new DeliveryProfile(
                preferences.allows(category, NotificationPreferences.Channel.PUSH),
                preferences.allows(category, NotificationPreferences.Channel.EMAIL),
                quiet,
                preferences.previewMode().name(),
                locale,
                address));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, String> displayNames(Collection<UUID> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, String> names = new java.util.HashMap<>();
        for (var account : accounts.findAllById(userIds)) {
            names.put(account.userId(), account.displayName() == null || account.displayName().isBlank()
                    ? account.handle() : account.displayName());
        }
        return Map.copyOf(names);
    }

    // ------------------------------------------------------------------ the port

    /**
     * Whether {@code notifications} may create this notification.
     *
     * <p>Only asks about {@code IN_APP}, because that is the only channel that exists. When push ships, the
     * caller will need to ask per channel — and the reason this method takes no channel today is that inventing
     * the parameter now would mean guessing what the push path needs.
     */
    @Override
    @Transactional(readOnly = true)
    public boolean allowsInApp(UUID recipientId, NotificationCategory category) {
        if (category.isCritical()) {
            // Short-circuited before the read. Not an optimisation: it means a database failure cannot suppress
            // a security alert, which is the one notification whose absence is dangerous.
            return true;
        }
        try {
            return store.load(recipientId)
                    .allows(category, NotificationPreferences.Channel.IN_APP);
        } catch (RuntimeException e) {
            // Fails open. See the class comment.
            log.warn("Could not read notification preferences for {}; delivering anyway", recipientId, e);
            return true;
        }
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Boolean> allowsInApp(Collection<UUID> recipientIds,
                                          NotificationCategory category) {
        if (recipientIds == null || recipientIds.isEmpty()) {
            return Map.of();
        }
        if (category.isCritical()) {
            Map<UUID, Boolean> all = new java.util.HashMap<>();
            recipientIds.forEach(id -> all.put(id, true));
            return Map.copyOf(all);
        }
        try {
            Map<UUID, Boolean> resolved = new java.util.HashMap<>();
            store.loadAll(recipientIds).forEach((userId, preferences) ->
                    resolved.put(userId, preferences.allows(
                            category, NotificationPreferences.Channel.IN_APP)));
            recipientIds.forEach(id -> resolved.putIfAbsent(id, true));
            return Map.copyOf(resolved);
        } catch (RuntimeException e) {
            log.warn("Could not batch-read notification preferences; delivering to all", e);
            Map<UUID, Boolean> all = new java.util.HashMap<>();
            recipientIds.forEach(id -> all.put(id, true));
            return Map.copyOf(all);
        }
    }

    // ------------------------------------------------------------------ the settings surface

    /** The caller's own preferences, with the configurable category list a client needs to render them. */
    @Transactional(readOnly = true)
    public View read(NexoraPrincipal actor) {
        NotificationPreferences preferences = store.load(actor.userId());
        return viewOf(preferences, store.lastUpdated(actor.userId()).isPresent());
    }

    private View viewOf(NotificationPreferences preferences, boolean customised) {
        return new View(
                NotificationPreferences.configurableCategories().stream()
                        .map(category -> new CategoryView(
                                category.name(),
                                preferences.allows(category, NotificationPreferences.Channel.IN_APP),
                                preferences.allows(category, NotificationPreferences.Channel.PUSH),
                                preferences.allows(category, NotificationPreferences.Channel.EMAIL)))
                        .toList(),
                preferences.previewMode().name(),
                preferences.quietHoursStart(),
                preferences.quietHoursEnd(),
                // Surfaced so a client can be honest rather than showing a switch that does nothing: each is true
                // only when a real provider is configured in this deployment.
                push.available(),
                emailAvailable,
                customised);
    }

    /**
     * Applies a partial change.
     *
     * <p>Partial rather than a whole-document replace, because a client that has to send everything will
     * eventually send a stale everything — and the field it silently reverts will be the one somebody just
     * changed on another device.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for an unknown category, channel or preview mode, or
     *         for quiet hours outside 0–23. Also for an attempt to configure a critical category, which is
     *         refused with an explanation rather than silently ignored
     */
    @Transactional
    public View update(NexoraPrincipal actor, Command command) {
        NotificationPreferences preferences = store.loadForUpdate(actor.userId(), clock.instant());

        if (command.categories() != null) {
            for (Map.Entry<String, Set<String>> entry : command.categories().entrySet()) {
                NotificationCategory category = parseCategory(entry.getKey());
                if (category.isCritical()) {
                    // Refused loudly. Silently ignoring it would let a client believe it had turned security
                    // alerts off, and then show the user a switch in the wrong position.
                    throw NexoraException.validation("categories." + entry.getKey(), "NOT_CONFIGURABLE",
                            "Security and enforcement notices can't be turned off.");
                }
                preferences = preferences.with(category, parseChannels(entry.getValue()));
            }
        }

        if (command.previewMode() != null) {
            preferences = preferences.withPreviewMode(parsePreviewMode(command.previewMode()));
        }

        if (command.quietHoursStart() != null || command.quietHoursEnd() != null) {
            Integer start = command.quietHoursStart();
            Integer end = command.quietHoursEnd();
            // Both or neither. One alone is a window with no other edge, and the schema's check constraint
            // refuses it — catching it here gives a comprehensible message instead of a 500.
            if (start == null || end == null) {
                throw NexoraException.validation("quietHours", "INCOMPLETE",
                        "Quiet hours need both a start and an end.");
            }
            requireHour(start, "quietHoursStart");
            requireHour(end, "quietHoursEnd");
            preferences = preferences.withQuietHours(start, end);
        }

        if (Boolean.TRUE.equals(command.clearQuietHours())) {
            preferences = preferences.withQuietHours(null, null);
        }

        store.save(actor.userId(), preferences, clock.instant());
        log.info("Notification preferences updated for {}", actor.userId());

        // The receipt is the exact saved merge, not a second tolerant read that could substitute defaults.
        return viewOf(preferences, true);
    }

    /** Removes an account's preferences. Called by the deletion saga. */
    @Transactional
    public int deleteFor(UUID userId) {
        return store.deleteFor(userId);
    }

    // ------------------------------------------------------------------ parsing

    private static NotificationCategory parseCategory(String value) {
        try {
            return NotificationCategory.valueOf(value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException | NullPointerException e) {
            throw NexoraException.validation("categories", "UNKNOWN_CATEGORY",
                    "We don't recognise that notification type.");
        }
    }

    private static Set<NotificationPreferences.Channel> parseChannels(Set<String> values) {
        if (values == null) {
            return Set.of();
        }
        Set<NotificationPreferences.Channel> channels = new LinkedHashSet<>();
        for (String value : values) {
            try {
                channels.add(NotificationPreferences.Channel.valueOf(
                        value.trim().toUpperCase(Locale.ROOT)));
            } catch (IllegalArgumentException | NullPointerException e) {
                throw NexoraException.validation("channels", "UNKNOWN_CHANNEL",
                        "We don't recognise that delivery channel.");
            }
        }
        return channels;
    }

    private static NotificationPreferences.PreviewMode parsePreviewMode(String value) {
        try {
            return NotificationPreferences.PreviewMode.valueOf(value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw NexoraException.validation("previewMode", "UNKNOWN",
                    "Choose FULL, SENDER_ONLY or GENERIC.");
        }
    }

    private static void requireHour(int value, String field) {
        if (value < 0 || value > 23) {
            throw NexoraException.validation(field, "OUT_OF_RANGE", "Use an hour between 0 and 23.");
        }
    }

    // ------------------------------------------------------------------ types

    /**
     * @param categories  category name to the set of enabled channel names. Only the categories being changed
     *                    need to be present
     * @param clearQuietHours true removes the window. Separate from sending nulls, because a partial update
     *                        treats absent as "leave alone" and there would otherwise be no way to express
     *                        "remove"
     */
    public record Command(
            Map<String, Set<String>> categories,
            String previewMode,
            Integer quietHoursStart,
            Integer quietHoursEnd,
            Boolean clearQuietHours
    ) {
    }

    /**
     * @param pushAvailable  false while no push provider is configured. Surfaced so a client can say
     *                       "coming soon" instead of showing a switch that changes nothing
     * @param emailAvailable likewise
     * @param customised     whether this account has ever changed anything. Lets a client distinguish
     *                       "these are the defaults" from "this is what they chose"
     */
    public record View(
            java.util.List<CategoryView> categories,
            String previewMode,
            Integer quietHoursStart,
            Integer quietHoursEnd,
            boolean pushAvailable,
            boolean emailAvailable,
            boolean customised
    ) {
    }

    public record CategoryView(String category, boolean inApp, boolean push, boolean email) {
    }
}
