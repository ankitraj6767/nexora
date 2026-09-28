package com.nexora.auth.web;

import com.nexora.auth.domain.ClientContext;
import com.nexora.auth.domain.IssuedSession;
import com.nexora.auth.domain.LoginOutcome;
import com.nexora.auth.domain.LoginService;
import com.nexora.auth.domain.MfaService;
import com.nexora.auth.domain.PasswordService;
import com.nexora.auth.domain.PhoneService;
import com.nexora.auth.domain.RegistrationService;
import com.nexora.auth.domain.SessionService;
import com.nexora.auth.domain.TokenIssuer;
import com.nexora.auth.domain.VerificationService;
import com.nexora.auth.domain.WebauthnService;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.PermitStaffFactorEnrolment;
import com.nexora.platform.security.RequiresPermission;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * The authentication API.
 *
 * <h2>Bearer tokens only, no cookies</h2>
 * Nothing here sets a cookie and nothing here reads one. The web app terminates its cookie session in the
 * Next.js BFF and calls these endpoints with a bearer token ({@code adr/0012}), which makes CSRF against
 * this API structurally impossible rather than merely defended — a browser-attached credential is not
 * accepted at all.
 *
 * <h2>Which routes are anonymous, and why each one is safe</h2>
 * Registration, verification, login, MFA completion, refresh and password reset are all reachable without
 * a token, because each of them <em>is</em> how a caller obtains one. Each carries its own credential (a
 * password, a code, a ticket, a refresh token), each is rate limited with a fail-closed limiter, and each
 * returns a response that is identical whether or not the target account exists.
 *
 * <p>The {@link PermitAnonymous#reason()} on each is printed in the startup endpoint inventory, so the
 * complete public surface of this controller is auditable from one log line.
 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final RegistrationService registration;
    private final VerificationService verification;
    private final LoginService login;
    private final MfaService mfa;
    private final TokenIssuer tokenIssuer;
    private final SessionService sessionService;
    private final PasswordService passwords;
    private final AccountDirectory accounts;
    private final RateLimiter rateLimiter;
    /**
     * Only for {@code GET /auth/mfa}, which reports how many keys the caller has enrolled.
     *
     * <p>The ceremonies themselves live in {@link WebauthnController}; this controller does not run one.
     */
    private final WebauthnService webauthn;
    private final NexoraProperties properties;
    private final PhoneService phones;
    private final com.nexora.auth.domain.DeviceVerificationService devices;
    private final com.nexora.auth.domain.PhoneRegistrationService phoneRegistration;

    public AuthController(PhoneService phones,
                          RegistrationService registration,
                          VerificationService verification,
                          LoginService login,
                          MfaService mfa,
                          TokenIssuer tokenIssuer,
                          SessionService sessionService,
                          PasswordService passwords,
                          AccountDirectory accounts,
                          RateLimiter rateLimiter,
                          WebauthnService webauthn,
                          NexoraProperties properties,
                          com.nexora.auth.domain.DeviceVerificationService devices,
                          com.nexora.auth.domain.PhoneRegistrationService phoneRegistration) {
        this.phoneRegistration = phoneRegistration;
        this.devices = devices;
        this.registration = registration;
        this.verification = verification;
        this.login = login;
        this.mfa = mfa;
        this.tokenIssuer = tokenIssuer;
        this.sessionService = sessionService;
        this.passwords = passwords;
        this.accounts = accounts;
        this.rateLimiter = rateLimiter;
        this.webauthn = webauthn;
        this.properties = properties;
        this.phones = phones;
    }

    // ------------------------------------------------------------------ registration

    @PostMapping("/register")
    @PermitAnonymous(reason = "Registration is how an account comes to exist. Rate limited per IP and "
            + "per /24, both fail-closed, and the response is identical whether or not the address was "
            + "already taken.")
    public ResponseEntity<AuthResponses.VerificationPendingResponse> register(
            @Valid @RequestBody AuthRequests.RegisterRequest request,
            HttpServletRequest httpRequest) {

        ClientContext client = ClientContexts.from(httpRequest);
        RegistrationService.RegistrationResult result = registration.register(
                new RegistrationService.RegisterCommand(
                        request.handle(),
                        request.displayName(),
                        request.email(),
                        request.password(),
                        request.birthDate(),
                        defaultIfBlank(request.region(), "ROW"),
                        // Passed through as supplied, including null. Deliberately not defaulted: an invented
                        // country would decide the account's privacy region, and "ROW because the client sent
                        // nothing" is a different fact from "ROW because the account is in Brazil".
                        request.countryCode(),
                        defaultIfBlank(request.locale(), resolveLocale(httpRequest)),
                        defaultIfBlank(request.timezone(), "Asia/Kolkata"),
                        request.clientFingerprint(),
                        request.inviteToken()),
                client);

        // 202, not 201: at this point an account may or may not have been created, and the caller is
        // deliberately not told which. Claiming 201 Created would be a lie half the time.
        return ResponseEntity.accepted()
                .body(AuthResponses.VerificationPendingResponse.of(result));
    }

    @PostMapping("/verify-email")
    @PermitAnonymous(reason = "The emailed code is the credential. Attempt-capped per challenge and "
            + "rate limited per destination and per IP.")
    public AuthResponses.TokenResponse verifyEmail(
            @Valid @RequestBody AuthRequests.VerifyEmailRequest request,
            HttpServletRequest httpRequest) {

        IssuedSession session = verification.verifyEmail(
                request.email(), request.code(), ClientContexts.from(httpRequest));
        return AuthResponses.TokenResponse.of(session);
    }

    /**
     * Phone-first registration, step one: texts a code to the number.
     *
     * <p>202 with the same {@code {destinationHint, channel: "SMS", validForSeconds}} whether or not the number is
     * already on an account. A taken number is texted nothing — see {@code PhoneRegistrationService} for why that,
     * and not a "someone tried to sign up" notice, is the safer choice.
     */
    @PostMapping("/register/phone/start")
    @PermitAnonymous(reason = "Starts phone-first registration by texting a code. Refuses numbers outside the allowed "
            + "prefixes, is metered per number and per IP (fail-closed, because every text is billed), creates no "
            + "account, and answers identically whether or not the number is already registered.")
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.ACCEPTED)
    public AuthResponses.VerificationPendingResponse startPhoneRegistration(
            @Valid @RequestBody AuthRequests.PhoneRegistrationStartRequest request,
            HttpServletRequest httpRequest) {
        return AuthResponses.VerificationPendingResponse.of(phoneRegistration.start(
                request.phoneE164(),
                defaultIfBlank(request.locale(), resolveLocale(httpRequest)),
                ClientContexts.from(httpRequest)));
    }

    /**
     * Phone-first registration, step two: redeems the code, creates the account with the number as its verified
     * primary contact and no email, and signs in. Returns the same token response as {@code /verify-email}.
     */
    @PostMapping("/register/phone/verify")
    @PermitAnonymous(reason = "The texted code is the credential. Attempt-capped per challenge, rate limited per "
            + "number and per IP, then the fail-closed signup meters; the age, region, handle and password rules are "
            + "the email registration's own.")
    public AuthResponses.TokenResponse verifyPhoneRegistration(
            @Valid @RequestBody AuthRequests.PhoneRegistrationVerifyRequest request,
            HttpServletRequest httpRequest) {
        IssuedSession session = phoneRegistration.verify(
                new com.nexora.auth.domain.PhoneRegistrationService.VerifyCommand(
                        request.phone(),
                        request.code(),
                        request.handle(),
                        request.displayName(),
                        request.password(),
                        request.birthDate(),
                        // The country decides the region (CountryRegions); ROW is only the fallback it overrides.
                        "ROW",
                        request.country(),
                        defaultIfBlank(request.locale(), resolveLocale(httpRequest)),
                        defaultIfBlank(request.timezone(), "Asia/Kolkata"),
                        request.clientFingerprint(),
                        request.inviteToken()),
                ClientContexts.from(httpRequest));
        return AuthResponses.TokenResponse.of(session);
    }

    @PostMapping("/resend-verification")
    @PermitAnonymous(reason = "Needed before an account can authenticate. Rate limited per address, "
            + "fail-closed, and the response never reveals whether anything was sent.")
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.ACCEPTED)
    public AuthResponses.VerificationPendingResponse resendVerification(
            @Valid @RequestBody AuthRequests.ResendVerificationRequest request,
            HttpServletRequest httpRequest) {

        return AuthResponses.VerificationPendingResponse.of(
                registration.resendEmailVerification(
                        request.email(),
                        defaultIfBlank(request.locale(), resolveLocale(httpRequest)),
                        ClientContexts.from(httpRequest)));
    }

    @GetMapping("/handle-available")
    @PermitAnonymous(reason = "Handles are public by construction - a profile URL already reveals "
            + "whether one is in use. Rate limited to 30/hour per IP to stop bulk enumeration, and a "
            + "reserved handle is reported simply as taken.")
    public AuthResponses.HandleAvailabilityResponse handleAvailable(
            @RequestParam("handle") String handle,
            HttpServletRequest httpRequest) {

        rateLimiter.consumeOrThrow(RateLimitPolicy.HANDLE_AVAILABILITY,
                RateLimiter.ipKey(httpRequest.getRemoteAddr()));
        return AuthResponses.HandleAvailabilityResponse.of(handle, accounts.checkHandle(handle));
    }

    // ------------------------------------------------------------------ sign in

    @PostMapping("/login")
    @PermitAnonymous(reason = "The password is the credential. Two fail-closed limiters (per account, "
            + "per IP), progressive lockout, and a uniform response with equalised timing for unknown "
            + "accounts.")
    public AuthResponses.LoginResponse login(
            @Valid @RequestBody AuthRequests.LoginRequest request,
            HttpServletRequest httpRequest) {

        LoginOutcome outcome = login.login(
                request.identifier(), request.password(), ClientContexts.from(httpRequest));

        return AuthResponses.LoginResponse.of(outcome);
    }

    @PostMapping("/login/phone")
    @PermitAnonymous(reason = "Texts a sign-in code to a verified number. Refuses numbers outside the allowed "
            + "prefixes, is metered per number and per IP (fail-closed, because every text is billed), and "
            + "answers identically whether or not the number is on an account.")
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.ACCEPTED)
    public PhoneService.SignInRequested requestPhoneSignIn(
            @Valid @RequestBody AuthRequests.PhoneSignInRequest request,
            HttpServletRequest httpRequest) {
        return phones.requestSignIn(request.phone(), ClientContexts.from(httpRequest));
    }

    @PostMapping("/login/phone/verify")
    @PermitAnonymous(reason = "The texted code is the credential. Attempt-capped per challenge, rate limited "
            + "per number and per IP, and an account with a second factor is still asked for it.")
    public AuthResponses.LoginResponse verifyPhoneSignIn(
            @Valid @RequestBody AuthRequests.PhoneSignInVerifyRequest request,
            HttpServletRequest httpRequest) {
        return AuthResponses.LoginResponse.of(
                phones.completeSignIn(request.phone(), request.code(), ClientContexts.from(httpRequest)));
    }

    @PostMapping("/mfa")
    @PermitAnonymous(reason = "The MFA ticket from the password step is the credential. Single-use, "
            + "5-minute, attempt-capped, and bound to the device that passed the password step.")
    public AuthResponses.LoginResponse completeMfa(
            @Valid @RequestBody AuthRequests.MfaRequest request,
            HttpServletRequest httpRequest) {

        LoginOutcome.Authenticated authenticated = mfa.completeLogin(
                request.mfaTicket(), request.code(), ClientContexts.from(httpRequest));
        return AuthResponses.LoginResponse.authenticated(
                authenticated.session(), authenticated.newDevice(), authenticated.reactivated());
    }

    /**
     * Completes a sign-in that answered {@code DEVICE_VERIFICATION_REQUIRED}.
     *
     * <p>Answers like {@code /login}: {@code AUTHENTICATED} with tokens on success. {@code OTP_INVALID} for a wrong
     * code (the ticket survives until its attempts run out); {@code SESSION_REVOKED} for a ticket that is unknown,
     * expired, used up or presented from another device.
     */
    @PostMapping("/login/device/verify")
    @PermitAnonymous(reason = "The device ticket from the password step plus the code sent to the account's verified "
            + "contact are the credential. Single-use, short-lived, attempt-capped, bound to the device that passed "
            + "the password step, and rate limited per IP and per account (fail-closed).")
    public AuthResponses.LoginResponse verifyDevice(@Valid @RequestBody AuthRequests.DeviceVerifyRequest request,
                                                    HttpServletRequest httpRequest) {
        return AuthResponses.LoginResponse.of(
                devices.complete(request.deviceTicket(), request.code(), ClientContexts.from(httpRequest)));
    }

    /** Sends a fresh code on the same ticket. At most three times per ticket, and metered per account. */
    @PostMapping("/login/device/resend")
    @PermitAnonymous(reason = "Holds only a live device ticket, which proves the password step passed. Capped per "
            + "ticket and metered on OTP_SEND per account and OTP_VERIFY per IP, both fail-closed.")
    public AuthResponses.LoginResponse resendDeviceCode(
            @Valid @RequestBody AuthRequests.DeviceResendRequest request, HttpServletRequest httpRequest) {
        return AuthResponses.LoginResponse.of(devices.resend(request.deviceTicket(), ClientContexts.from(httpRequest)));
    }

    @PostMapping("/refresh")
    @PermitAnonymous(reason = "The refresh token is the credential, and the access token is expected to "
            + "be expired here. Single-use with rotation; replaying a used token revokes the whole "
            + "family.")
    public AuthResponses.TokenResponse refresh(
            @Valid @RequestBody AuthRequests.RefreshRequest request,
            HttpServletRequest httpRequest) {

        IssuedSession session = tokenIssuer.rotate(
                request.refreshToken(), ClientContexts.from(httpRequest));
        return AuthResponses.TokenResponse.of(session);
    }

    @PostMapping("/logout")
    @RequiresPermission(Permission.AUTH_SESSION_REVOKE_OWN)
    @PermitStaffFactorEnrolment(because = "Ending your own session must never be refused. A staff account "
            + "that cannot sign out because it has not signed in strongly enough is left holding a live "
            + "session it has no way to close, which is worse than the state the check is protecting.")
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.NO_CONTENT)
    public void logout() {
        sessionService.signOut(CurrentPrincipal.require());
    }

    // ------------------------------------------------------------------ sessions

    @GetMapping("/sessions")
    @RequiresPermission(Permission.AUTH_SESSION_LIST_OWN)
    public List<AuthResponses.SessionResponse> listSessions() {
        return sessionService.listOwn(CurrentPrincipal.require()).stream()
                .map(AuthResponses.SessionResponse::of)
                .toList();
    }

    @DeleteMapping("/sessions/{sessionId}")
    @RequiresPermission(Permission.AUTH_SESSION_REVOKE_OWN)
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.NO_CONTENT)
    public void revokeSession(@PathVariable UUID sessionId) {
        // Scoped to the caller's own sessions inside the service: a session id belonging to somebody
        // else produces a 404, not a 403, so the id space is not probeable.
        sessionService.revokeOwn(CurrentPrincipal.require(), sessionId);
    }

    @PostMapping("/sessions/revoke-others")
    @RequiresPermission(Permission.AUTH_SESSION_REVOKE_OWN)
    public AuthResponses.SessionsRevokedResponse revokeOtherSessions() {
        return new AuthResponses.SessionsRevokedResponse(
                sessionService.revokeAllOthers(CurrentPrincipal.require()));
    }

    @GetMapping("/signins")
    @RequiresPermission(Permission.AUTH_SESSION_LIST_OWN)
    public List<AuthResponses.SigninResponse> recentSignins(
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return sessionService.recentSignins(CurrentPrincipal.require(), limit).stream()
                .map(AuthResponses.SigninResponse::of)
                .toList();
    }

    // ------------------------------------------------------------------ password

    /**
     * Changes the password.
     *
     * <p>No {@code stepUpMinutes} declaration, deliberately. The request carries the current password,
     * which is a stronger proof than a step-up and — critically — one that a password-only session can
     * actually produce. Requiring a step-up here would make a password change impossible for exactly the
     * users who have no second factor, which is the group that needs it most.
     */
    @PostMapping("/password/change")
    @RequiresPermission(value = Permission.AUTH_PASSWORD_CHANGE_OWN, audited = true)
    public AuthResponses.PasswordChangedResponse changePassword(
            @Valid @RequestBody AuthRequests.ChangePasswordRequest request) {

        NexoraPrincipal actor = CurrentPrincipal.require();
        int ended = passwords.changePassword(
                actor, request.currentPassword(), request.newPassword());
        return new AuthResponses.PasswordChangedResponse(ended);
    }

    @PostMapping("/password/forgot")
    @PermitAnonymous(reason = "A user who cannot sign in has to be able to start a reset. Fail-closed "
            + "limiters per address and per IP, and the response is identical for a known and an "
            + "unknown address.")
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.ACCEPTED)
    public void forgotPassword(
            @Valid @RequestBody AuthRequests.ForgotPasswordRequest request,
            HttpServletRequest httpRequest) {

        passwords.requestReset(
                request.email(),
                defaultIfBlank(request.locale(), resolveLocale(httpRequest)),
                ClientContexts.from(httpRequest));
    }

    /**
     * Starts a password reset by text: the recovery path for an account whose recovery channel is its phone. 202
     * whether or not the number is on an account; only a number on an account that can sign in is texted.
     */
    @PostMapping("/password/forgot/phone")
    @PermitAnonymous(reason = "A user who cannot sign in has to be able to start a reset, and a phone-first account "
            + "has no email to reset through. Refuses numbers outside the allowed prefixes; fail-closed reset and SMS "
            + "meters per number and per IP; identical response for a known and an unknown number.")
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.ACCEPTED)
    public void forgotPasswordByPhone(
            @Valid @RequestBody AuthRequests.PhonePasswordForgotRequest request,
            HttpServletRequest httpRequest) {
        passwords.requestPhoneReset(request.phone(), request.locale(), ClientContexts.from(httpRequest));
    }

    @PostMapping("/password/reset/phone")
    @PermitAnonymous(reason = "The texted single-use code is the credential. Attempt-capped per challenge, rate "
            + "limited per number and per IP, and every session ends on success.")
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.NO_CONTENT)
    public void resetPasswordByPhone(@Valid @RequestBody AuthRequests.PhonePasswordResetRequest request,
                                     HttpServletRequest httpRequest) {
        passwords.confirmPhoneReset(request.phone(), request.code(), request.newPassword(),
                ClientContexts.from(httpRequest));
    }

    @PostMapping("/password/reset")
    @PermitAnonymous(reason = "The emailed single-use token is the credential. Ends every session on "
            + "success, because a reset is the response to a suspected takeover.")
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.NO_CONTENT)
    public void resetPassword(@Valid @RequestBody AuthRequests.ResetPasswordRequest request) {
        passwords.confirmReset(request.token(), request.newPassword());
    }

    // ------------------------------------------------------------------ MFA management

    @GetMapping("/mfa")
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    @PermitStaffFactorEnrolment(because = "Reports the caller's own factor status and nothing else. A "
            + "staff account short of a factor has to be able to read which factors it has and which "
            + "the platform supports, or it cannot tell what to enrol.")
    public AuthResponses.MfaStatusResponse mfaStatus() {
        return AuthResponses.MfaStatusResponse.of(
                mfa.status(CurrentPrincipal.require()),
                properties.webauthn().configured(),
                webauthn.list(CurrentPrincipal.require()).size());
    }

    /**
     * Starts TOTP enrolment.
     *
     * <p>Returns the seed once. The factor is not active until {@link #confirmTotp} succeeds, so an
     * abandoned enrolment cannot lock anyone out.
     */
    @PostMapping("/mfa/totp")
    @RequiresPermission(value = Permission.AUTH_MFA_ENROLL_OWN, audited = true)
    @PermitStaffFactorEnrolment(because = "This is how the first TOTP factor is enrolled. Gating it on "
            + "already having a factor means a staff account signing in with a password alone can never "
            + "enrol one, which leaves the account permanently unusable rather than protected.")
    public AuthResponses.TotpEnrolmentResponse beginTotp() {
        MfaService.TotpEnrolment enrolment = mfa.beginTotpEnrolment(CurrentPrincipal.require());
        return new AuthResponses.TotpEnrolmentResponse(
                enrolment.secretBase32(),
                enrolment.provisioningUri(),
                properties.branding().productName());
    }

    @PostMapping("/mfa/totp/confirm")
    @RequiresPermission(value = Permission.AUTH_MFA_ENROLL_OWN, audited = true)
    @PermitStaffFactorEnrolment(because = "The second half of first-factor enrolment. Reachable for the "
            + "same reason as beginning it — and pointless to allow the start of a ceremony that cannot "
            + "be finished.")
    public AuthResponses.RecoveryCodesResponse confirmTotp(
            @Valid @RequestBody AuthRequests.CodeRequest request) {
        return AuthResponses.RecoveryCodesResponse.of(
                mfa.confirmTotpEnrolment(CurrentPrincipal.require(), request.code()));
    }

    /**
     * Removes the second factor.
     *
     * <p>Step-up protected. Safe to require here, unlike on a password change: the user demonstrably has
     * a working factor, so they can always produce one.
     */
    @DeleteMapping("/mfa/totp")
    @RequiresPermission(value = Permission.AUTH_MFA_REMOVE_OWN, stepUpMinutes = 15, audited = true)
    @org.springframework.web.bind.annotation.ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeTotp() {
        mfa.removeTotp(CurrentPrincipal.require());
    }

    @PostMapping("/mfa/recovery-codes")
    @RequiresPermission(value = Permission.AUTH_MFA_RECOVERY_CODES_REGENERATE_OWN,
            stepUpMinutes = 15, audited = true)
    public AuthResponses.RecoveryCodesResponse regenerateRecoveryCodes() {
        return AuthResponses.RecoveryCodesResponse.of(
                mfa.regenerateRecoveryCodes(CurrentPrincipal.require()));
    }

    /** Re-asserts a factor, opening the step-up window for sensitive actions. */
    @PostMapping("/step-up")
    @RequiresPermission(Permission.AUTH_STEPUP_PERFORM)
    @PermitStaffFactorEnrolment(because = "Asserting a factor is how the check comes to be satisfied. "
            + "This route consumes a factor and grants nothing else, so refusing it for want of a factor "
            + "is circular.")
    public AuthResponses.StepUpResponse stepUp(
            @Valid @RequestBody AuthRequests.CodeRequest request) {

        java.time.Instant at = mfa.stepUp(CurrentPrincipal.require(), request.code());
        return new AuthResponses.StepUpResponse(
                at, properties.jwt().stepUpWindow().toSeconds());
    }

    // ------------------------------------------------------------------ helpers

    private static String defaultIfBlank(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value;
    }

    /**
     * Resolves a locale for outbound mail from {@code Accept-Language}.
     *
     * <p>Falls back to {@code en-IN} rather than the JVM default, because the JVM default is a property of
     * the server and has nothing to do with the user.
     */
    private static String resolveLocale(HttpServletRequest request) {
        Locale locale = request.getLocale();
        return locale == null ? "en-IN" : locale.toLanguageTag();
    }
}
