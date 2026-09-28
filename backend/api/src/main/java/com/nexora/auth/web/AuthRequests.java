package com.nexora.auth.web;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Past;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.time.LocalDate;

/**
 * Request bodies for the authentication endpoints.
 *
 * <h2>Why validation is here and not only in the service</h2>
 * Bean Validation rejects a malformed body before any service runs, which keeps a 400 cheap and keeps the
 * service free of shape-checking. It is <b>not</b> the security boundary: every rule that matters — handle
 * uniqueness, password strength, age, region — is re-checked in the domain, because a validation
 * annotation only sees one field at a time and only on this one path.
 *
 * <h2>Unknown fields are rejected</h2>
 * {@code spring.jackson.deserialization.fail-on-unknown-properties=true} makes a body carrying, say,
 * {@code "role": "ADMIN"} a {@code 400} rather than a silently ignored field. Silently ignoring it is how
 * a mass-assignment bug hides ({@code THREAT_MODEL.md} T-05).
 */
public final class AuthRequests {

    private AuthRequests() {
    }

    /**
     * @param handle      lower-case, 3-24 characters. The pattern here mirrors the database check
     *                    constraint; the authoritative rule lives in {@code HandleNormaliser}
     * @param password    length is checked here only to reject something absurd early. The real policy is
     *                    {@code PasswordPolicy}
     * @param birthDate   required. Under-13 is refused by the domain, not by an annotation, because the
     *                    error needs a distinct code
     * @param region      optional; resolved from the request when absent
     */
    public record RegisterRequest(
            @NotBlank
            @Size(min = 3, max = 24)
            @Pattern(regexp = "^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$",
                    message = "Use 3-24 lower-case letters, numbers, dots or underscores.")
            String handle,

            @NotBlank @Size(max = 50) String displayName,
            @NotBlank @Email @Size(max = 320) String email,
            @NotBlank @Size(min = 1, max = 200) String password,
            @NotNull @Past LocalDate birthDate,

            @Pattern(regexp = "^(EU_UK|IN|US_STATE|ROW)$") String region,

            /**
             * ISO-3166 alpha-2, optional.
             *
             * <p>Additive, so existing clients keep working. When supplied it <b>decides</b> the region rather
             * than merely accompanying it: a self-declared region with no cross-check is an opt-out from the
             * strictest privacy defaults, and a country is the more specific fact. See {@code CountryRegions}.
             *
             * <p>Either case is accepted and the domain folds it. Membership of the ISO list is deliberately not
             * validated here — a well-formed but unassigned code maps to the {@code ROW} profile, which is the
             * same outcome a typo should have.
             */
            @Pattern(regexp = "^[A-Za-z]{2}$", message = "Use a two-letter country code.")
            String countryCode,

            @Size(max = 10) String locale,
            @Size(max = 64) String timezone,
            @Size(max = 128) String clientFingerprint,

            /**
             * The token from an invite link, optional and additive. A token that is unknown, revoked, expired or
             * used up is ignored rather than refused, so the response cannot confirm whether a link existed. The
             * follow it leads to happens at email verification — see {@code socialgraph.api.Invites}.
             */
            @Size(max = 64) @Pattern(regexp = "^[A-Za-z0-9_-]*$", message = "That invite link isn't valid.")
            String inviteToken
    ) {
        /** Never prints the password, the email or the invite token. */
        @Override
        public String toString() {
            return "RegisterRequest[handle=%s, region=%s, country=%s]"
                    .formatted(handle, region, countryCode);
        }
    }

    public record VerifyEmailRequest(
            @NotBlank @Email @Size(max = 320) String email,
            @NotBlank @Pattern(regexp = "^[0-9]{6}$", message = "Enter the 6-digit code.") String code
    ) {
        @Override
        public String toString() {
            return "VerifyEmailRequest[code withheld]";
        }
    }

    public record ResendVerificationRequest(
            @NotBlank @Email @Size(max = 320) String email,
            @Size(max = 10) String locale
    ) {
    }

    /**
     * @param identifier an email address or a handle. Both are accepted because users do not remember
     *                   which one they signed up with
     */
    public record LoginRequest(
            @NotBlank @Size(max = 320) String identifier,
            @NotBlank @Size(max = 200) String password
    ) {
        @Override
        public String toString() {
            return "LoginRequest[identifier and password withheld]";
        }
    }

    /**
     * @param mfaTicket the opaque ticket returned by the password step
     * @param code      a TOTP code or a recovery code. One field, because the user types them into one box
     */
    public record MfaRequest(
            @NotBlank @Size(max = 128) String mfaTicket,
            @NotBlank @Size(min = 6, max = 20) String code
    ) {
        @Override
        public String toString() {
            return "MfaRequest[ticket and code withheld]";
        }
    }

    /**
     * @param deviceTicket from the {@code DEVICE_VERIFICATION_REQUIRED} sign-in response
     * @param code         the six digits that were sent
     */
    public record DeviceVerifyRequest(
            @NotBlank @Size(max = 128) String deviceTicket,
            @NotBlank @jakarta.validation.constraints.Pattern(regexp = "^\\s*[0-9]{6}\\s*$") String code
    ) {
        @Override
        public String toString() {
            return "DeviceVerifyRequest[ticket and code withheld]";
        }
    }

    public record DeviceResendRequest(@NotBlank @Size(max = 128) String deviceTicket) {
        @Override
        public String toString() {
            return "DeviceResendRequest[ticket withheld]";
        }
    }

    /** @param phone a full international number; spaces and hyphens are fine */
    /**
     * Starts phone-first registration. The number may be typed with spaces or a leading {@code 00}; it is normalised
     * to E.164 server-side.
     */
    public record PhoneRegistrationStartRequest(
            @NotBlank @Size(max = 32) String phoneE164,
            @Size(max = 10) String locale
    ) {
        @Override
        public String toString() {
            return "PhoneRegistrationStartRequest[number withheld]";
        }
    }

    /**
     * Completes phone-first registration. The same field rules as {@link RegisterRequest}, minus the email, plus the
     * number and its code. {@code password} is optional: without one the account signs in by texted code and can set
     * a password through {@code POST /password/forgot/phone}.
     */
    public record PhoneRegistrationVerifyRequest(
            @NotBlank @Size(max = 32) String phone,
            @NotBlank @Pattern(regexp = "^[0-9]{6}$", message = "Enter the 6-digit code.") String code,
            @NotBlank
            @Size(min = 3, max = 24)
            @Pattern(regexp = "^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$",
                    message = "Use 3-24 lower-case letters, numbers, dots or underscores.")
            String handle,
            @NotBlank @Size(max = 50) String displayName,
            @Size(min = 1, max = 200) String password,
            @NotNull @Past LocalDate birthDate,
            /** ISO-3166 alpha-2. Required here: it decides the privacy region, as it does for email registration. */
            @NotBlank @Pattern(regexp = "^[A-Za-z]{2}$", message = "Use a two-letter country code.") String country,
            @Size(max = 10) String locale,
            @Size(max = 64) String timezone,
            @Size(max = 128) String clientFingerprint,
            @Size(max = 64) @Pattern(regexp = "^[A-Za-z0-9_-]*$", message = "That invite link isn't valid.")
            String inviteToken
    ) {
        /** Never prints the number, the code, the password or the invite token. */
        @Override
        public String toString() {
            return "PhoneRegistrationVerifyRequest[handle=%s, country=%s]".formatted(handle, country);
        }
    }

    /** Starts a password reset by text, for an account whose recovery channel is its number. */
    public record PhonePasswordForgotRequest(
            @NotBlank @Size(max = 32) String phone,
            @Size(max = 10) String locale
    ) {
        @Override
        public String toString() {
            return "PhonePasswordForgotRequest[number withheld]";
        }
    }

    public record PhonePasswordResetRequest(
            @NotBlank @Size(max = 32) String phone,
            @NotBlank @Pattern(regexp = "^[0-9]{6}$", message = "Enter the 6-digit code.") String code,
            @NotBlank @Size(max = 200) String newPassword
    ) {
        @Override
        public String toString() {
            return "PhonePasswordResetRequest[number, code and password withheld]";
        }
    }

    public record PhoneSignInRequest(
            @NotBlank @Size(max = 32) String phone
    ) {
        @Override
        public String toString() {
            return "PhoneSignInRequest[number withheld]";
        }
    }

    public record PhoneSignInVerifyRequest(
            @NotBlank @Size(max = 32) String phone,
            @NotBlank @jakarta.validation.constraints.Pattern(regexp = "^[0-9]{6}$") String code
    ) {
        @Override
        public String toString() {
            return "PhoneSignInVerifyRequest[number and code withheld]";
        }
    }

    public record RefreshRequest(
            @NotBlank @Size(max = 128) String refreshToken
    ) {
        @Override
        public String toString() {
            return "RefreshRequest[token withheld]";
        }
    }

    public record ChangePasswordRequest(
            @NotBlank @Size(max = 200) String currentPassword,
            @NotBlank @Size(max = 200) String newPassword
    ) {
        @Override
        public String toString() {
            return "ChangePasswordRequest[passwords withheld]";
        }
    }

    public record ForgotPasswordRequest(
            @NotBlank @Email @Size(max = 320) String email,
            @Size(max = 10) String locale
    ) {
    }

    public record ResetPasswordRequest(
            @NotBlank @Size(max = 128) String token,
            @NotBlank @Size(max = 200) String newPassword
    ) {
        @Override
        public String toString() {
            return "ResetPasswordRequest[token and password withheld]";
        }
    }

    public record CodeRequest(
            @NotBlank @Size(min = 6, max = 20) String code
    ) {
        @Override
        public String toString() {
            return "CodeRequest[code withheld]";
        }
    }
}
