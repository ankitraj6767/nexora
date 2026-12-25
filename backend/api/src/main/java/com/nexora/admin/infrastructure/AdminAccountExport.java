package com.nexora.admin.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Subject-owned announcement and staff-history metadata, not a copy of administrative records. */
@Component
public class AdminAccountExport implements AccountExport {

    private static final List<String> DISMISSALS = List.of("announcement_id", "dismissed_at");
    private static final List<String> ACCEPTED_INVITATIONS = List.of(
            "role", "grant_expires_at", "created_at", "accepted_at");
    private static final List<String> DISABLEMENTS = List.of(
            "disabled_at", "lifted_at", "sessions_revoked");

    private final TableExporter exporter;

    public AdminAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "admin";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of("admin_announcement_dismissal", DISMISSALS,
                "admin_staff_invitation", ACCEPTED_INVITATIONS,
                "admin_staff_disablement", DISABLEMENTS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset dismissals = sink.dataset("admin_announcement_dismissals", "Announcements you dismissed",
                "The identifiers and dismissal times of announcements you dismissed.");
        exporter.exportBy("admin_announcement_dismissal", DISMISSALS, "user_id", userId,
                "dismissed_at", dismissals::row);

        Dataset invitations = sink.dataset("admin_staff_invitations_accepted", "Staff invitations you accepted",
                "Role and dates of invitations accepted by your account, without security or staff-review details.");
        exporter.exportBy("admin_staff_invitation", ACCEPTED_INVITATIONS, "accepted_user_id", userId,
                "accepted_at", invitations::row);

        Dataset disablements = sink.dataset("admin_staff_disablement_history", "Your staff disablement history",
                "The dates staff access was disabled and lifted, and how many sessions were revoked.");
        exporter.exportBy("admin_staff_disablement", DISABLEMENTS, "user_id", userId,
                "disabled_at", disablements::row);

        sink.omit("Other accounts' administrative records and retained staff attribution",
                "Staff authorship and administrative actions concerning other accounts are not the subject's "
                        + "personal participation records.");
        sink.omit("Staff invitation credentials, address hashes and hints, internal reasons and review details",
                "These may contain security-sensitive material, internal decision records or other people's data. "
                        + "Your own accepted role and disablement dates are included instead.");
    }
}
