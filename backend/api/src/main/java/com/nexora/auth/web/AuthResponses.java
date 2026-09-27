package com.nexora.auth.web;

import com.nexora.auth.domain.IssuedSession;
import com.nexora.auth.domain.MfaService;
import com.nexora.auth.domain.RegistrationService;
import com.nexora.auth.domain.SessionService;
import com.nexora.identity.api.AccountDirectory;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Response bodies for the authentication endpoints.
 *
 * <h2>Separate from the domain records on purpose</h2>
 * A domain record is free to change shape as the domain does; a response body is a published contract.
 * Returning domain objects directly is how a refactor silently becomes a breaking API change, and how an
 * internal field ends up on the wire because somebody added it for an unrelated reason.
 *
 * <h2>What is never in here</h2>
 * A full IP address, a raw user agent, another account's contact details, or any hint about whether an
 * account exists. The session list carries platform, coarse version, approximate city and timestamps —
 * enough for "was that me?", not enough to fingerprint the owner's other devices from a stolen session.
 */
public final class AuthResponses {

    private AuthResponses() {
    }

    /**
     * A token pair.
     *
     * <p>{@code tokenType} is always {@code Bearer} and is included because clients build the
     * {@code Authorization} header from it rather than hardcoding a string.
     */
    public record TokenResponse(
            String tokenType,
            String accessToken,
            long expiresIn,
            Instant accessTokenExpiresAt,
            String refreshToken,
            Instant refreshTokenExpiresAt,
            UUID sessionId
    ) {
        public static TokenResponse of(IssuedSession session) {
            return new TokenResponse(
                    "Bearer",
                    session.accessToken(),
                    session.expiresInSeconds(),
                    session.accessExpiresAt(),
                    session.refreshToken(),
                    session.refreshExpiresAt(),
                    session.sessionId());
        }

        /** Never prints either token. */
        @Override
        public String toString() {
            return "TokenResponse[sessionId=%s, expiresIn=%d]".formatted(sessionId, expiresIn);
        }
    }

    /**
     * The result of a password step.
     *
     * <p>Exactly one of {@code tokens} or {@code mfa} is populated. {@code status} says which, so a client
     * branches on a documented string rather than on which field happens to be null.
     */
    public record LoginResponse(
            String status,
            TokenResponse tokens,
            MfaChallengeResponse mfa,
            boolean newDevice,
            boolean reactivated,
            /*
             * Added with new-device verification, as the last component so existing clients that read
             * status/tokens/mfa see exactly what they saw before. Present only when status is
             * DEVICE_VERIFICATION_REQUIRED; a client that does not know that status treats the response as a
             * failed sign-in, which is the safe reading.
             */
            DeviceVerificationResponse deviceVerification
    ) {
        public LoginResponse(String status, TokenResponse tokens, MfaChallengeResponse mfa, boolean newDevice,
                             boolean reactivated) {
            this(status, tokens, mfa, newDevice, reactivated, null);
        }

        /** Every sign-in outcome, in one place, so a new variant cannot be mapped differently by two routes. */
        public static LoginResponse of(com.nexora.auth.domain.LoginOutcome outcome) {
            return switch (outcome) {
                case com.nexora.auth.domain.LoginOutcome.Authenticated a ->
                        authenticated(a.session(), a.newDevice(), a.reactivated());
                case com.nexora.auth.domain.LoginOutcome.MfaRequired m ->
                        mfaRequired(m.mfaTicket(), m.methods(), m.expiresAt());
                case com.nexora.auth.domain.LoginOutcome.DeviceVerificationRequired d ->
                        new LoginResponse("DEVICE_VERIFICATION_REQUIRED", null, null, true, false,
                                new DeviceVerificationResponse(d.ticket(), d.channel(), d.destinationHint(),
                                        d.expiresAt()));
            };
        }
        /**
         * @param reactivated true when this sign-in brought a deactivated account back, so the client can say
         *                    "welcome back, your account is active again" rather than letting somebody discover
         *                    the change later and wonder who made it
         */
        public static LoginResponse authenticated(IssuedSession session, boolean newDevice,
                                                  boolean reactivated) {
            return new LoginResponse("AUTHENTICATED", TokenResponse.of(session), null,
                    newDevice, reactivated);
        }

        public static LoginResponse mfaRequired(String ticket, java.util.Set<String> methods,
                                               Instant expiresAt) {
            return new LoginResponse("MFA_REQUIRED", null,
                    new MfaChallengeResponse(ticket, List.copyOf(methods), expiresAt), false, false);
        }
    }

    public record MfaChallengeResponse(String mfaTicket, List<String> methods, Instant expiresAt) {
        @Override
        public String toString() {
            return "MfaChallengeResponse[methods=%s]".formatted(methods);
        }
    }

    /**
     * @param deviceTicket    redeem with the code at {@code POST /api/v1/auth/login/device/verify}
     * @param channel         {@code EMAIL} or {@code SMS}
     * @param destinationHint where the code went, masked
     */
    public record DeviceVerificationResponse(String deviceTicket, String channel, String destinationHint,
                                             Instant expiresAt) {
        @Override
        public String toString() {
            return "DeviceVerificationResponse[channel=%s]".formatted(channel);
        }
    }

    /**
     * The uniform signup / resend acknowledgement.
     *
     * <p>Identical whether an account was created, an address was already taken, or nothing happened at
     * all. {@code destinationHint} is a mask of the address the caller just typed, so they can catch their
     * own typo without the response revealing anything they did not already supply.
     */
    public record VerificationPendingResponse(
            String destinationHint,
            String channel,
            long validForSeconds
    ) {
        public static VerificationPendingResponse of(RegistrationService.RegistrationResult result) {
            return new VerificationPendingResponse(
                    result.destinationHint(), result.channel(), result.validFor().toSeconds());
        }
    }

    public record SessionResponse(
            UUID sessionId,
            String platform,
            String appVersion,
            String approximateCity,
            Instant createdAt,
            Instant lastSeenAt,
            boolean current,
            List<String> authMethods
    ) {
        public static SessionResponse of(SessionService.SessionSummary summary) {
            return new SessionResponse(
                    summary.sessionId(), summary.platform(), summary.appVersion(),
                    summary.approximateCity(), summary.createdAt(), summary.lastSeenAt(),
                    summary.current(), summary.authMethods());
        }
    }

    public record SigninResponse(
            Instant at,
            String outcome,
            String platform,
            String appVersion,
            String approximateCity,
            boolean newDevice,
            boolean currentSession
    ) {
        public static SigninResponse of(com.nexora.security.api.LoginEventRecorder.Signin signin) {
            return new SigninResponse(
                    signin.at(), signin.outcome(), signin.platform(), signin.appVersion(),
                    signin.approximateCity(), signin.newDevice(), signin.currentSession());
        }
    }

    public record MfaStatusResponse(
            boolean totpEnrolled,
            long recoveryCodesRemaining,
            List<String> methods,
            int webauthnCredentials,
            boolean webauthnAvailable
    ) {
        /**
         * @param webauthnConfigured whether this deployment can run a ceremony at all. Derived from
         *                           {@code NexoraProperties.Webauthn#configured()} rather than a
         *                           standalone flag, so it cannot claim passkeys are available while the
         *                           relying-party id is unset. Surfaced so a client hides the button
         *                           instead of showing one that returns {@code 501}
         * @param webauthnCredentials how many keys the caller has enrolled. Distinct from the flag above:
         *                           "passkeys work here" and "you have one" are different facts, and a
         *                           client needs both to choose between "Add a passkey" and "Manage
         *                           passkeys"
         */
        public static MfaStatusResponse of(MfaService.MfaStatus status, boolean webauthnConfigured,
                                           int webauthnCredentials) {
            java.util.List<String> methods = new java.util.ArrayList<>(status.methods());
            if (webauthnCredentials > 0) {
                // Kept in step with LoginService.availableSecondFactors on purpose: a status screen that
                // lists the factors differently from the ones login will actually accept is worse than
                // one that lists none.
                methods.add(0, "webauthn");
            }
            return new MfaStatusResponse(
                    status.totpEnrolled(),
                    status.recoveryCodesRemaining(),
                    List.copyOf(methods),
                    webauthnCredentials,
                    webauthnConfigured);
        }
    }

    /**
     * A started TOTP enrolment.
     *
     * @param secret          base32, for manual entry
     * @param provisioningUri {@code otpauth://} URI for the QR code
     */
    public record TotpEnrolmentResponse(String secret, String provisioningUri, String issuer) {
        @Override
        public String toString() {
            return "TotpEnrolmentResponse[secret and URI withheld]";
        }
    }

    /**
     * The recovery codes, returned once.
     *
     * <p>{@code shownOnce} is true to make the contract explicit to the client author: there is no
     * endpoint that returns these again.
     */
    public record RecoveryCodesResponse(List<String> codes, boolean shownOnce) {
        public static RecoveryCodesResponse of(List<String> codes) {
            return new RecoveryCodesResponse(codes, true);
        }

        @Override
        public String toString() {
            return "RecoveryCodesResponse[%d codes withheld]".formatted(codes.size());
        }
    }

    /**
     * Handle availability.
     *
     * <p>{@code reason} is {@code TAKEN} for anything unavailable, including reserved names, so the
     * reserved list cannot be enumerated by probing.
     */
    public record HandleAvailabilityResponse(
            String handle,
            boolean available,
            String reason,
            List<String> suggestions
    ) {
        public static HandleAvailabilityResponse of(String handle,
                                                    AccountDirectory.HandleAvailability availability) {
            return new HandleAvailabilityResponse(
                    handle, availability.available(), availability.reason(),
                    availability.suggestions());
        }
    }

    /** @param otherSessionsEnded how many sessions the change signed out, so the UI can say so */
    public record PasswordChangedResponse(int otherSessionsEnded) {
    }

    public record StepUpResponse(Instant steppedUpAt, long validForSeconds) {
    }

    /** @param sessionsEnded how many were revoked */
    public record SessionsRevokedResponse(int sessionsEnded) {
    }
}
