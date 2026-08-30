package com.nexora.auth.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports sign-in history, devices and enrolled second factors.
 *
 * <h2>This is the participant where the allow-list earns its place</h2>
 * The {@code auth} module holds {@code password_hash}, an encrypted TOTP seed, recovery-code hashes, refresh-token
 * hashes, password-reset token hashes, WebAuthn public keys and push tokens. A {@code SELECT *} on any of five
 * tables here would put credential material into a ZIP that gets emailed around — and it would keep doing so
 * silently as the schema grew. Nothing in this class reads those columns, and the reason nothing can accidentally
 * start to is that every column is named.
 *
 * <p>{@code auth_credential} is therefore not exported at all rather than exported with two harmless columns. The
 * only fields on it are the hash, its parameters and a breach-check timestamp; there is no row a person benefits
 * from and there is a table nobody should have a reason to widen.
 *
 * <h2>Sessions are the sign-in history</h2>
 * There is no separate login-event table: a revoked session keeps its row, so {@code auth_session} is the record of
 * every sign-in, with the IP, coarse city, user agent, which factors were used, and when and why it ended. Exported
 * in full because this is the dataset somebody reads when they think an account has been accessed by someone else,
 * and it is the reason the export matters to them today rather than in the abstract.
 *
 * <p>{@code device_id_hash} is held back throughout. It is a one-way hash of a client-generated device identifier,
 * used to recognise a returning device; the {@code label} and {@code platform} columns are the human-readable half
 * and they are exported.
 */
@Component
public class AuthAccountExport implements AccountExport {

    private static final List<String> SESSION_COLUMNS = List.of(
            "id", "platform", "app_version", "ip_address", "user_agent", "approximate_city",
            "auth_methods", "last_step_up_at", "created_at", "last_seen_at", "revoked_at",
            "revoke_reason");

    private static final List<String> DEVICE_COLUMNS = List.of(
            "id", "platform", "label", "trusted_at", "first_seen_at", "last_seen_at");

    private static final List<String> WEBAUTHN_COLUMNS = List.of(
            "id", "label", "transports", "backed_up", "discoverable", "uv_capable",
            "attestation_type", "aaguid", "created_at", "last_used_at", "last_verified_at");

    private static final List<String> TOTP_COLUMNS = List.of(
            "user_id", "digits", "period_seconds", "confirmed_at", "created_at", "last_used_at");

    private static final List<String> OAUTH_COLUMNS = List.of(
            "id", "provider", "email", "linked_at");

    private final TableExporter exporter;

    public AuthAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "auth";
    }

    @Override
    public int order() {
        return ORDER_HISTORY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "auth_session", SESSION_COLUMNS,
                "auth_device", DEVICE_COLUMNS,
                "auth_webauthn_credential", WEBAUTHN_COLUMNS,
                "auth_mfa_totp", TOTP_COLUMNS,
                "auth_oauth_identity", OAUTH_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset sessions = sink.dataset("auth_sign_in_history",
                "Sign-in history",
                "Every session on your account, current and ended: when it started, the IP address and "
                        + "approximate city it came from, the browser or app, which factors were used to "
                        + "open it, and when and why it ended. This is the file to read if you think "
                        + "somebody else has signed in.");
        exporter.exportBy("auth_session", SESSION_COLUMNS, "user_id", userId, "created_at",
                sessions::row);

        Dataset devices = sink.dataset("auth_devices",
                "Devices",
                "Devices we have recognised on your account, when each was first and last seen, and "
                        + "whether you marked it as trusted.");
        exporter.exportBy("auth_device", DEVICE_COLUMNS, "user_id", userId, "first_seen_at",
                devices::row);

        Dataset passkeys = sink.dataset("auth_passkeys",
                "Passkeys",
                "The passkeys enrolled on your account and what each one is capable of. The public key "
                        + "is not included; it is of no use to you and the private half never left your "
                        + "device.");
        exporter.exportBy("auth_webauthn_credential", WEBAUTHN_COLUMNS, "user_id", userId, "created_at",
                passkeys::row);

        Dataset totp = sink.dataset("auth_authenticator_app",
                "Authenticator app",
                "Whether an authenticator app is set up, and when it was last used. The shared secret "
                        + "is not included.");
        exporter.exportBy("auth_mfa_totp", TOTP_COLUMNS, "user_id", userId, null, totp::row);

        Dataset oauth = sink.dataset("auth_linked_accounts",
                "Linked sign-in providers",
                "Any Google or Apple account linked to this one.");
        exporter.exportBy("auth_oauth_identity", OAUTH_COLUMNS, "user_id", userId, "linked_at",
                oauth::row);

        sink.omit("Your password, and everything derived from it",
                "We hold a one-way Argon2id hash and nothing else. It cannot be turned back into your "
                        + "password, and handing it over would let anybody who obtained this archive try "
                        + "to crack it offline at their leisure.");
        sink.omit("Your authenticator secret, recovery codes, session tokens and passkey public keys",
                "Every one of these is a credential rather than a record about you. An export is a copy "
                        + "that gets moved around; the whole point of these values is that they do not.");
        sink.omit("The device fingerprint we use to recognise a returning device",
                "It is a one-way hash of an identifier your app generates. The readable part — the "
                        + "platform and the label you gave the device — is in the devices file.");
    }
}
