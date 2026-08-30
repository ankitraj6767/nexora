package com.nexora.privacy.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports privacy settings, every change ever made to them, consent records and the account's own data requests.
 *
 * <h2>The change log is the part that matters</h2>
 * {@code privacy_settings_change} records every transition with {@code actor_id} and a {@code more_restrictive}
 * flag. Exporting it is what lets somebody check a claim they would otherwise have to take on trust: that nobody
 * else loosened their privacy settings. The {@code actor_id} column is the whole value of the dataset — a change log
 * that did not say who made each change would be decorative.
 *
 * <h2>The archive contains this export's own request row</h2>
 * {@code privacy_data_request} is exported, so an archive lists the request that produced it, in
 * {@code IN_PROGRESS}. That is a slightly odd artefact and it is left in deliberately: the alternative is filtering
 * the current request out, which means writing code whose only effect is to make the archive disagree with the
 * database.
 *
 * <p>{@code export_object_key} is held back — it is an internal storage path, and the download comes from an
 * endpoint that re-checks ownership rather than from a key anybody holds. {@code manifest_hash} is also held back
 * from the dataset, because for the current request it is not yet computed and for earlier ones the README already
 * carries the hash of the archive being read.
 */
@Component
public class PrivacyAccountExport implements AccountExport {

    private static final List<String> SETTINGS_COLUMNS = List.of(
            "user_id", "settings", "explicit_keys", "version", "updated_at", "profile_visibility",
            "profile_searchability", "search_engine_indexing", "suggest_to_others",
            "personalised_recommendations", "analytics_telemetry");

    private static final List<String> CHANGE_COLUMNS = List.of(
            "id", "setting_key", "old_value", "new_value", "more_restrictive", "actor_id", "changed_at");

    private static final List<String> CONSENT_COLUMNS = List.of(
            "id", "purpose", "decision", "consent_version", "mechanism", "region", "decided_at",
            "expires_at");

    private static final List<String> REQUEST_COLUMNS = List.of(
            "id", "request_type", "status", "identity_verified_at", "grace_ends_at", "started_at",
            "completed_at", "export_expires_at", "retention_exceptions", "failure_reason",
            "created_at");

    private final TableExporter exporter;

    public PrivacyAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "privacy";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "privacy_settings", SETTINGS_COLUMNS,
                "privacy_settings_change", CHANGE_COLUMNS,
                "privacy_consent_record", CONSENT_COLUMNS,
                "privacy_data_request", REQUEST_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset settings = sink.dataset("privacy_settings",
                "Your privacy settings",
                "Every privacy setting on the account as it stands now. explicit_keys lists the ones "
                        + "you chose yourself, as opposed to the ones still on their default.");
        exporter.exportBy("privacy_settings", SETTINGS_COLUMNS, "user_id", userId, null, settings::row);

        Dataset changes = sink.dataset("privacy_settings_history",
                "Every privacy setting change",
                "Each change to a privacy setting, what it was before and after, who made it, and "
                        + "whether it tightened or loosened. Use this to check that only you have ever "
                        + "changed them.");
        exporter.exportBy("privacy_settings_change", CHANGE_COLUMNS, "user_id", userId, "changed_at",
                changes::row);

        Dataset consents = sink.dataset("privacy_consents",
                "Consent decisions",
                "What you were asked to consent to, what you decided, which version of the notice you "
                        + "saw, and how you were asked.");
        exporter.exportBy("privacy_consent_record", CONSENT_COLUMNS, "user_id", userId, "decided_at",
                consents::row);

        Dataset requests = sink.dataset("privacy_data_requests",
                "Your data requests",
                "Every export or deletion you have asked for, including this one. "
                        + "retention_exceptions, where present, names anything a deletion had to keep.");
        exporter.exportBy("privacy_data_request", REQUEST_COLUMNS, "user_id", userId, "created_at",
                requests::row);

        sink.omit("The device identifier attached to a consent record",
                "It is stored as a one-way hash so a consent can be matched to the device that gave it "
                        + "without the device being identifiable. The hash tells you nothing.");
    }
}
