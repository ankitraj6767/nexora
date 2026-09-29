package com.nexora.identity.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports who the account is: handle, display name, locale, contact addresses, handle history.
 *
 * <h2>Three columns are held back, and each for a different reason</h2>
 * {@code handle_normalized}, {@code identity_email.normalized} and {@code identity_phone.normalized} are derived
 * forms we compute in order to compare — they contain nothing the un-normalised column does not, so exporting them
 * would pad the archive with our implementation details.
 *
 * <p>{@code lookup_hash} is different: it is {@code HMAC(address, contactLookupPepper)}, and the pepper is a secret
 * that never leaves the deployment. Handing over a keyed hash discloses nothing useful to the person and does
 * disclose one known plaintext/ciphertext pair under our long-lived contact-discovery key. That is a small
 * weakening of a control that exists to stop the table being reversed into an address book, in exchange for a
 * column nobody can read.
 *
 * <p>{@code registration_cluster_id} is the one worth arguing about. It is a pointer into
 * {@code identity_registration_cluster}, which groups accounts that registered from a shared signal — the raw
 * material for detecting mass registration. It is genuinely a fact about this account, so leaving it out is a real
 * omission and is stated as one. It is left out because the id is only meaningful as a key into a group of
 * <em>other people's</em> accounts, and the useful reading of it ("we think this account is related to these
 * others") is exactly what an evasion attempt wants to confirm.
 *
 * <h2>Staff roles are exported; who granted them is not</h2>
 * {@code identity_user_role} names {@code granted_by} and carries a {@code justification} written by one staff
 * member about another. The role itself is a fact about the account and is exported. The other two are somebody
 * else's words about them, held for an audit purpose, and the account-status surface already exists for anything a
 * person needs to see about their own standing.
 */
@Component
public class IdentityAccountExport implements AccountExport {

    private static final List<String> USER_COLUMNS = List.of(
            "id", "handle", "display_name", "state", "account_type", "birth_date", "age_band",
            "region", "country_code", "locale", "timezone", "content_languages", "translate_automatically",
            "is_staff", "restricted_processing", "last_active_at", "created_at", "updated_at");

    private static final List<String> EMAIL_COLUMNS = List.of(
            "id", "address", "is_primary", "verified_at", "created_at");

    private static final List<String> PHONE_COLUMNS = List.of(
            "id", "e164", "country_code", "is_primary", "verified_at", "created_at");

    private static final List<String> HANDLE_HISTORY_COLUMNS = List.of(
            "id", "previous_handle", "new_handle", "changed_at");

    private static final List<String> ROLE_COLUMNS = List.of(
            "id", "role", "granted_at", "expires_at");

    private final TableExporter exporter;

    public IdentityAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "identity";
    }

    @Override
    public int order() {
        return ORDER_IDENTITY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "identity_user", USER_COLUMNS,
                "identity_email", EMAIL_COLUMNS,
                "identity_phone", PHONE_COLUMNS,
                "identity_handle_history", HANDLE_HISTORY_COLUMNS,
                "identity_user_role", ROLE_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset account = sink.dataset("identity_account",
                "Your account",
                "The core record: your handle, display name, account type, language and region, "
                        + "the languages you read posts in and your translation choice, "
                        + "when you joined and when you were last active.");
        exporter.exportBy("identity_user", USER_COLUMNS, "id", userId, null, account::row);

        Dataset emails = sink.dataset("identity_email_addresses",
                "Email addresses",
                "Every email address on the account, whether it is the primary one, and when it was "
                        + "verified.");
        exporter.exportBy("identity_email", EMAIL_COLUMNS, "user_id", userId, "created_at", emails::row);

        Dataset phones = sink.dataset("identity_phone_numbers",
                "Phone numbers",
                "Every phone number on the account, in E.164 form, and when it was verified.");
        exporter.exportBy("identity_phone", PHONE_COLUMNS, "user_id", userId, "created_at", phones::row);

        Dataset handles = sink.dataset("identity_handle_history",
                "Username changes",
                "Every time your username changed, and what it changed from and to.");
        exporter.exportBy("identity_handle_history", HANDLE_HISTORY_COLUMNS, "user_id", userId,
                "changed_at", handles::row);

        Dataset roles = sink.dataset("identity_roles",
                "Roles",
                "Any staff or elevated role held on the account, and when it was granted. Empty for "
                        + "an ordinary account.");
        exporter.exportBy("identity_user_role", ROLE_COLUMNS, "user_id", userId, "granted_at", roles::row);

        sink.omit("The internal group we use to spot accounts registered together",
                "It is only meaningful as a key into other people's accounts, and telling you which "
                        + "accounts we grouped yours with would tell anybody evading a ban the same thing.");
        sink.omit("Keyed hashes of your email address and phone number",
                "They are computed with a secret that never leaves our systems and contain nothing the "
                        + "plain address above does not. Releasing them would weaken the protection that "
                        + "stops the table being turned back into an address book.");
        sink.omit("Who granted a staff role, and any note they wrote about it",
                "That is one staff member's record about another, kept for audit. Your own standing is "
                        + "on the account-status screen in the app.");
    }
}
