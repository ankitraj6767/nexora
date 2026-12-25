package com.nexora.privacy.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.PrivacySettingsService;
import jakarta.validation.constraints.NotNull;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The caller's own privacy settings.
 *
 * <p>Read and write only for oneself. There is no endpoint that reads another account's settings, not even
 * for staff: the settings document describes precisely what a person wants kept private, so it is the last
 * thing that should be browsable. Surfaces that need to <em>act</em> on someone's settings go through
 * {@code PrivacyDecisionService}, which returns a decision rather than the reasoning behind it.
 */
@RestController
@RequestMapping("/api/v1/privacy")
public class PrivacyController {

    private final PrivacySettingsService settings;

    public PrivacyController(PrivacySettingsService settings) {
        this.settings = settings;
    }

    /**
     * Every setting, resolved.
     *
     * <p>Returns the whole catalogue with each key's current value, whether it was explicitly chosen, and
     * what the default would be. A settings screen needs all three: without {@code explicit} it cannot
     * show "using the default", and without {@code defaultValue} it cannot offer "reset".
     */
    @GetMapping("/settings")
    @RequiresPermission(Permission.USERS_PRIVACY_READ_OWN)
    public SettingsResponse read() {
        return response(settings.own(CurrentPrincipal.require()));
    }

    private static SettingsResponse response(PrivacySettings resolved) {
        List<SettingValue> values = java.util.Arrays.stream(PrivacySetting.values())
                .map(setting -> new SettingValue(
                        setting.key(),
                        setting.kind().name(),
                        String.valueOf(resolved.values().get(setting)),
                        String.valueOf(setting.defaultFor(resolved.minor())),
                        resolved.isExplicit(setting)))
                .toList();

        return new SettingsResponse(values, resolved.minor());
    }

    /**
     * Applies a partial update.
     *
     * <p>Only the supplied keys change, and each supplied key becomes permanently explicit — so a later
     * change to a product default will not move it. That is why the request is a sparse map rather than the
     * full object: a settings screen that submitted everything would mark all thirty keys explicit the
     * first time a user toggled one, and quietly opt them out of every future default improvement.
     */
    @PatchMapping("/settings")
    @RequiresPermission(value = Permission.USERS_PRIVACY_WRITE_OWN, audited = true)
    public SettingsResponse update(@RequestBody @NotNull UpdateSettingsRequest request) {
        return response(settings.update(CurrentPrincipal.require(), request.changes()));
    }

    /**
     * @param changes setting key to value. Values are strings for level and audience settings, booleans
     *                for flags. An unknown key is a {@code 400}, not silently ignored
     */
    public record UpdateSettingsRequest(Map<String, Object> changes) {
        public UpdateSettingsRequest {
            changes = changes == null ? Map.of() : new LinkedHashMap<>(changes);
        }
    }

    /**
     * @param minor whether minor defaults apply, so the client can explain why some options are absent
     */
    public record SettingsResponse(List<SettingValue> settings, boolean minor) {
    }

    /**
     * @param explicit     true when the user chose this value; false when it is following the default
     * @param defaultValue what this setting would be if never chosen, so "reset" is possible
     */
    public record SettingValue(
            String key,
            String kind,
            String value,
            String defaultValue,
            boolean explicit
    ) {
    }
}
