package com.nexora.users.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.users.domain.NotificationPreferenceService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.util.Set;

/**
 * Notification preferences.
 *
 * <h2>{@code PATCH}, not {@code PUT}</h2>
 * A client that has to send the whole document will eventually send a stale one, and the field it silently
 * reverts will be the one somebody just changed on another device. Only what is present is applied.
 *
 * <h2>Security and enforcement notices are refused, not ignored</h2>
 * Attempting to configure a critical category returns {@code 400} with a specific field code. Silently ignoring
 * it would let a client believe it had turned security alerts off, and then render the switch in the wrong
 * position — so the user would think they had done something they had not.
 *
 * <h2>The response says which channels actually work</h2>
 * {@code pushAvailable} and {@code emailAvailable} are both false, because no provider is configured. Surfaced
 * rather than hidden so a client can say "coming soon" instead of offering a switch that changes nothing. The
 * choice is still stored: it is the user's, and it should survive until we can honour it.
 */
@RestController
@RequestMapping("/api/v1/users/me/notification-preferences")
public class NotificationPreferenceController {

    private final NotificationPreferenceService preferences;

    public NotificationPreferenceController(NotificationPreferenceService preferences) {
        this.preferences = preferences;
    }

    /**
     * The caller's own preferences.
     *
     * <p>Read with {@code USERS_ACCOUNT_READ_OWN} rather than the write permission: reading your own settings is
     * part of reading your own account, and a separate read permission would be one nobody would ever withhold
     * independently.
     */
    @GetMapping
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public NotificationPreferenceService.View read() {
        return preferences.read(CurrentPrincipal.require());
    }

    @PatchMapping
    @RequiresPermission(Permission.USERS_NOTIFICATION_PREFS_WRITE_OWN)
    public NotificationPreferenceService.View update(
            @Valid @RequestBody UpdateRequest request) {
        return preferences.update(CurrentPrincipal.require(),
                new NotificationPreferenceService.Command(
                        request.categories(),
                        request.previewMode(),
                        request.quietHoursStart(),
                        request.quietHoursEnd(),
                        request.clearQuietHours()));
    }

    /**
     * @param categories       category name to the set of enabled channels. Only what is changing needs to be
     *                         present. An empty set means "off everywhere" for that category
     * @param previewMode      {@code FULL} | {@code SENDER_ONLY} | {@code GENERIC}. What a locked device may
     *                         show; {@code SENDER_ONLY} by default, because content on a lock screen is visible
     *                         to whoever is holding the phone
     * @param quietHoursStart  local hour 0–23. Both edges are required together: one alone is a window with no
     *                         other side, which the schema refuses
     * @param clearQuietHours  true removes the window. Distinct from sending nulls, because a partial update
     *                         reads absent as "leave alone" and there would otherwise be no way to say "remove"
     */
    public record UpdateRequest(
            @Size(max = 32) Map<String, Set<String>> categories,
            @Size(max = 16) String previewMode,
            @Min(0) @Max(23) Integer quietHoursStart,
            @Min(0) @Max(23) Integer quietHoursEnd,
            Boolean clearQuietHours
    ) {
    }
}
