package com.nexora.auth.api;

import java.util.UUID;

/**
 * Whether an account has a second sign-in factor enrolled: a passkey or a confirmed authenticator app.
 *
 * <p>A yes/no only. It says nothing about which factor, how many, or when it was used — that is
 * {@code GET /auth/mfa}, for the account itself. One caller today: {@code creators}, whose monetization readiness
 * checklist asks "is this account protected by more than a password" for the session's own account. Recovery
 * codes are not a factor (they are offered only alongside one), so an account holding codes and nothing else
 * answers false — the same rule sign-in applies.
 */
public interface SecondFactorStatus {

    boolean hasSecondFactor(UUID userId);
}
