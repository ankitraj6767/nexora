package com.nexora.security.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the sign-in event log — every attempt, not only the successful ones.
 *
 * <h2>This is a different table from the sessions {@code auth} exports, and both matter</h2>
 * {@code auth_session} is one row per session that was <em>opened</em>. {@code security_login_event} is one row per
 * <em>attempt</em>, including the failures, with the reason each failed and whether the device was new.
 *
 * <p>The failures are the point. A person who suspects somebody is trying to get into their account learns nothing
 * from a list of their own successful sign-ins; what they need is the twelve refused attempts from a city they have
 * never been to. Exporting only the sessions would produce an archive that looks like a security history and cannot
 * answer the one question people ask of it.
 *
 * <h2>Three things are withheld, and one of them is a judgement call</h2>
 * {@code device_id_hash} is a one-way hash, so it tells the reader nothing; {@code platform} and {@code app_version}
 * are the readable half and are exported.
 *
 * <p>{@code asn} is exported and the {@code ip_address} beside it is too, because both are already shown on the
 * sessions screen and withholding them would make the dataset useless for the purpose above.
 *
 * <p>{@code security_trust_override} and {@code security_sensitive_account} are not exported, and this is the
 * judgement call. They hold a computed trust level and a flag marking an account as needing extra care, each with a
 * staff member's id and a free-text reason. They are facts about the account, so leaving them out is a real
 * omission — stated as one. They are left out because the reason field is written by staff for staff and often
 * describes an ongoing concern, and because publishing a trust level tells somebody probing the system exactly which
 * behaviours moved it. {@code THREAT_MODEL.md} treats detection internals as non-disclosable for that reason.
 *
 * <h2>The audit log is not here either</h2>
 * {@code security_audit_event} rows naming this account are almost entirely records of staff actions taken
 * <em>on</em> it, held as the accountability record for those staff members. The account's own standing — what was
 * done and under which rule — is exported by {@code moderation}, which is the part the person is entitled to.
 */
@Component
public class SecurityAccountExport implements AccountExport {

    private static final List<String> LOGIN_EVENT_COLUMNS = List.of(
            "id", "outcome", "failure_reason", "method", "ip_address", "asn", "approximate_city",
            "platform", "app_version", "is_new_device", "created_at");

    private final TableExporter exporter;

    public SecurityAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "security";
    }

    @Override
    public int order() {
        return ORDER_HISTORY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of("security_login_event", LOGIN_EVENT_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset events = sink.dataset("security_sign_in_attempts",
                "Sign-in attempts",
                "Every attempt to sign in to your account, successful or not, with where it came from, "
                        + "how it was attempted, whether the device was new, and why it failed if it did. "
                        + "The refused attempts are the useful part if you think somebody is trying to get "
                        + "in.");
        exporter.exportBy("security_login_event", LOGIN_EVENT_COLUMNS, "user_id", userId, "created_at",
                events::row);

        sink.omit("Our internal trust and risk assessment of the account",
                "It is written by our staff, for our staff, and usually describes something ongoing. "
                        + "Publishing the score would also tell anybody probing the system which "
                        + "behaviours move it, which is how the check stops working.");
        sink.omit("The audit log of staff actions on your account",
                "Those rows are the accountability record for the staff member who acted, and the log is "
                        + "append-only by design. What was decided about your account, and under which "
                        + "rule, is in the moderation files.");
        sink.omit("The device fingerprint on each attempt",
                "A one-way hash of an identifier your app generates. The readable part — the platform "
                        + "and app version — is on every row above.");
    }
}
