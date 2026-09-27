package com.nexora.security.api;

import com.nexora.security.domain.LoginEventEntity;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The {@code security} module's authentication-telemetry surface.
 *
 * <p>{@code auth} records every attempt through this rather than writing {@code security_login_event}
 * itself. The split matters because the consumers of this data are security consumers — the stuffing
 * detector, the new-device alert, the account-takeover investigation — and they need the whole stream,
 * not just the part {@code auth} happened to consider interesting.
 */
public interface LoginEventRecorder {

    /**
     * Records an attempt and returns what was written.
     *
     * <p>Runs in its own transaction. A login failure must be recorded even when the surrounding
     * request is about to fail, because "the attempt that was rolled back" is precisely the attempt an
     * investigation needs.
     */
    RecordedAttempt record(Attempt attempt);

    /** Consecutive credential failures since the account's last success. Drives progressive lockout. */
    long consecutiveFailures(UUID userId);

    /** The "recent sign-ins" list. */
    List<Signin> recentSignins(UUID userId, int limit);

    /**
     * Whether this device has ever completed a sign-in for this account. Successes only, for the reason
     * {@code deviceSeenBefore} gives: a device that only ever failed is not one the owner has used. False for a null
     * hash.
     */
    boolean deviceKnown(UUID userId, byte[] deviceIdHash);

    /**
     * @param userId        null when the attempt targeted an address with no account
     * @param outcome       what happened
     * @param failureReason short stable token, e.g. {@code BAD_PASSWORD}; never a message
     * @param method        {@code pwd} | {@code otp} | {@code webauthn} | {@code oauth} | {@code refresh}
     */
    record Attempt(
            UUID userId,
            LoginEventEntity.Outcome outcome,
            String failureReason,
            String method,
            String ipAddress,
            String approximateCity,
            byte[] deviceIdHash,
            String platform,
            String appVersion,
            UUID sessionId
    ) {
        public static Attempt success(UUID userId, String method, String ipAddress,
                                      String approximateCity, byte[] deviceIdHash,
                                      String platform, String appVersion, UUID sessionId) {
            return new Attempt(userId, LoginEventEntity.Outcome.SUCCESS, null, method, ipAddress,
                    approximateCity, deviceIdHash, platform, appVersion, sessionId);
        }

        public static Attempt failure(UUID userId, LoginEventEntity.Outcome outcome, String reason,
                                      String method, String ipAddress, byte[] deviceIdHash,
                                      String platform, String appVersion) {
            return new Attempt(userId, outcome, reason, method, ipAddress, null, deviceIdHash,
                    platform, appVersion, null);
        }
    }

    /**
     * @param newDevice true when this device has never successfully authenticated for this account,
     *                  which is what the alert and the extra-verification step key off
     */
    record RecordedAttempt(UUID eventId, boolean newDevice) {
    }

    /** One row of the user-facing sign-in history. Never carries a full IP address. */
    record Signin(
            Instant at,
            String outcome,
            String platform,
            String appVersion,
            String approximateCity,
            boolean newDevice,
            boolean currentSession
    ) {
    }
}
