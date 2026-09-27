package com.nexora.auth.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases every credential and session {@code auth} holds.
 *
 * <p>Runs first in the saga, and that ordering is the point. The account has been signed out since the deletion
 * was requested thirty days ago, but a refresh token outlives an access token by a long way — and if content were
 * erased before credentials, a token holder could repopulate part of it while the saga was still running.
 * Closing the door is cheap and it makes everything after it monotonic.
 *
 * <h2>Nothing here is retained</h2>
 * Not even the login-event history, which lives in {@code security} and goes with it. A password hash, a TOTP
 * secret and a device list are the highest-value personal data in the system and have no purpose once the account
 * does not exist. The one argument for keeping any of it is fraud correlation, and the tombstone's
 * {@code ban_signal_flags} exists so that signal survives without the credential doing so.
 */
@Component
public class AuthAccountErasure implements AccountErasure {

    /**
     * Ordered so that a child table goes before its parent where the FK does not cascade, and so that the
     * credential itself goes last within this participant — if the erasure fails partway, an account with no
     * sessions and an intact credential is a recoverable state, and one with a live session and no credential
     * is not.
     */
    private static final java.util.List<String> TABLES = java.util.List.of(
            "auth_refresh_token",
            "auth_session",
            "auth_device",
            "auth_mfa_challenge",
            "auth_device_challenge",
            "auth_otp_challenge",
            "auth_password_reset",
            "auth_recovery_code",
            "auth_mfa_totp",
            "auth_webauthn_credential",
            "auth_oauth_identity",
            // LINK nonces are bound to the account; SIGN_IN ones carry no user_id and expire in minutes.
            "auth_oauth_authorization",
            "auth_credential");

    private final TableEraser eraser;

    public AuthAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "auth";
    }

    @Override
    public int order() {
        return ORDER_CREDENTIALS;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.copyOf(TABLES);
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        for (String table : TABLES) {
            removed += eraser.eraseBy(table, "user_id", userId);
        }
        return Result.of(removed);
    }
}
