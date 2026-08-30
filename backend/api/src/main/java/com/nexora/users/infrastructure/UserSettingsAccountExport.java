package com.nexora.users.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports notification preferences and onboarding progress.
 *
 * <p>Small, and worth having as its own participant rather than folded into {@code privacy}, for the same reason
 * {@code UserSettingsAccountErasure} is separate: these are the {@code users} module's tables, and a participant
 * that read another module's tables would be the ownership violation that the whole participant design exists to
 * avoid.
 *
 * <p>{@code preferences} is {@code jsonb} and is exported as embedded JSON. It is the one place a person can see
 * every notification category and their setting for each, including the categories the product does not currently
 * show a toggle for — which is more than the settings screen discloses, and correct: it is their configuration.
 */
@Component
public class UserSettingsAccountExport implements AccountExport {

    private static final List<String> NOTIFICATION_SETTING_COLUMNS = List.of(
            "user_id", "preferences", "preview_mode", "quiet_hours_start", "quiet_hours_end",
            "updated_at");

    private static final List<String> ONBOARDING_COLUMNS = List.of(
            "user_id", "current_step", "completed_steps", "skipped_steps", "completed_at",
            "started_at", "updated_at");

    private final TableExporter exporter;

    public UserSettingsAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "users";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "users_notification_setting", NOTIFICATION_SETTING_COLUMNS,
                "users_onboarding_state", ONBOARDING_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset notifications = sink.dataset("users_notification_preferences",
                "Notification preferences",
                "Your setting for every notification category, your preview mode, and any quiet hours "
                        + "you set.");
        exporter.exportBy("users_notification_setting", NOTIFICATION_SETTING_COLUMNS, "user_id",
                userId, null, notifications::row);

        Dataset onboarding = sink.dataset("users_onboarding",
                "Onboarding progress",
                "Which onboarding steps you completed, which you skipped, and when you finished.");
        exporter.exportBy("users_onboarding_state", ONBOARDING_COLUMNS, "user_id", userId, null,
                onboarding::row);
    }
}
