package com.nexora.auth.web;

import com.nexora.auth.domain.ClientContext;
import com.nexora.auth.domain.LoginOutcome;
import com.nexora.auth.domain.WebauthnService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.PermitStaffFactorEnrolment;
import com.nexora.platform.security.RequiresPermission;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * WebAuthn (passkey and security key) ceremonies.
 *
 * <h2>Passwordless sign-in</h2>
 * {@code /login/options} and {@code /login} are the one pair that takes no ticket: the passkey <em>is</em> the
 * sign-in. They stay non-oracular by construction — the options route takes no input at all, and every refusal on
 * the completion route is the same {@code PASSKEY_NOT_ACCEPTED} — and they open the session through the same
 * {@code LoginService} path as a password.
 *
 * <h2>Why the two second-factor routes are anonymous</h2>
 * {@code /assertion/options} and {@code /assertion} are reached between the password step and a session
 * existing, so there is no token to present. They are not unauthenticated in any meaningful sense: both
 * require the single-use, five-minute, device-bound MFA ticket issued by {@code POST /auth/login}, which
 * is the credential. Without a ticket there is nothing to ask about, which is what keeps
 * {@code /assertion/options} from becoming an oracle for "does this account have a passkey".
 *
 * <h2>Separate from {@link AuthController} on purpose</h2>
 * The ceremony surface is twelve routes with their own vocabulary, and folding it into a controller that is
 * already the largest in the module would bury the anonymous ones. The startup inventory prints every
 * {@link PermitAnonymous} reason, so keeping the passkey routes together makes that audit line readable.
 */
@RestController
@RequestMapping("/api/v1/auth/webauthn")
public class WebauthnController {

    private final WebauthnService webauthn;

    public WebauthnController(WebauthnService webauthn) {
        this.webauthn = webauthn;
    }

    // ------------------------------------------------------------------ enrolment

    /**
     * Options for {@code navigator.credentials.create}.
     *
     * <p>Enrolling a factor needs only a live session, not a step-up: somebody who has just signed in
     * with a password and has no second factor yet has nothing to step up <em>with</em>, and requiring
     * one would make the first passkey impossible to add. Removal is the direction that is protected.
     */
    @PostMapping("/registration/options")
    @RequiresPermission(value = Permission.AUTH_MFA_ENROLL_OWN, audited = true)
    @PermitStaffFactorEnrolment(because = "This is the only route that can begin enrolling a passkey, so "
            + "gating it on already holding one is the exact deadlock that made TRUST_SAFETY_ADMIN, ADMIN "
            + "and SUPER_ADMIN unusable. Starts a ceremony for the caller's own account and grants "
            + "nothing.")
    public WebauthnService.RegistrationOptions registrationOptions() {
        return webauthn.beginRegistration(CurrentPrincipal.require());
    }

    /** Completes enrolment with the authenticator's response. */
    @PostMapping("/registration")
    @RequiresPermission(value = Permission.AUTH_MFA_ENROLL_OWN, audited = true)
    @PermitStaffFactorEnrolment(because = "The second half of enrolling a passkey. Allowing the ceremony "
            + "to start and refusing its completion would be the same deadlock with an extra step.")
    @ResponseStatus(HttpStatus.CREATED)
    public WebauthnService.RegisteredCredential register(
            @Valid @RequestBody RegistrationRequest request) {
        return webauthn.finishRegistration(
                CurrentPrincipal.require(), request.response(), request.label());
    }

    /** The caller's registered keys. */
    @GetMapping("/credentials")
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    @PermitStaffFactorEnrolment(because = "Lists the caller's own keys, with no key material and no other "
            + "account's data. Needed to tell 'I have no passkey' from 'my passkey is not being accepted', "
            + "which are different problems with different fixes.")
    public List<WebauthnService.RegisteredCredential> credentials() {
        return webauthn.list(CurrentPrincipal.require());
    }

    /**
     * Removes a key.
     *
     * <p>Step-up protected, unlike enrolment. Safe to require here for the same reason it is safe on
     * {@code DELETE /auth/mfa/totp}: the caller demonstrably holds a working factor, so they can always
     * produce one. It is also the direction that matters — an attacker holding a session would remove a
     * factor, not add one.
     */
    @DeleteMapping("/credentials/{credentialId}")
    @RequiresPermission(value = Permission.AUTH_MFA_REMOVE_OWN, stepUpMinutes = 15, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeCredential(@PathVariable UUID credentialId) {
        webauthn.remove(CurrentPrincipal.require(), credentialId);
    }

    // ------------------------------------------------------------------ login

    /**
     * Options for {@code navigator.credentials.get}, during a login awaiting its second factor.
     */
    @PostMapping("/assertion/options")
    @PermitAnonymous(reason = "Reached between the password step and a session existing, so there is no "
            + "token to present. The single-use, 5-minute, device-bound MFA ticket from POST /auth/login "
            + "is the credential; without one there is nothing to ask about, so this cannot be used to "
            + "learn whether an account has a passkey. Rate limited per IP, fail-closed.")
    public WebauthnService.AssertionOptions assertionOptions(
            @Valid @RequestBody TicketRequest request,
            HttpServletRequest httpRequest) {
        return webauthn.beginLoginAssertion(request.mfaTicket(), ClientContexts.from(httpRequest));
    }

    /**
     * Completes the passkey factor and opens the session.
     *
     * <p>Returns the same {@code LoginResponse} shape as {@code POST /auth/mfa}, always
     * {@code AUTHENTICATED}, so a client has one branch for "the second factor succeeded" regardless of
     * which factor it was.
     */
    @PostMapping("/assertion")
    @PermitAnonymous(reason = "The MFA ticket plus a signature over a server-issued challenge are the "
            + "credentials. The ticket is single-use, attempt-capped and bound to the device that passed "
            + "the password step; the challenge is single-use and spent before the signature is checked.")
    public AuthResponses.LoginResponse assertion(
            @Valid @RequestBody AssertionRequest request,
            HttpServletRequest httpRequest) {

        LoginOutcome.Authenticated authenticated = webauthn.completeLoginAssertion(
                request.mfaTicket(), request.response(), ClientContexts.from(httpRequest));

        return AuthResponses.LoginResponse.authenticated(
                authenticated.session(), authenticated.newDevice(), authenticated.reactivated());
    }

    // ------------------------------------------------------------------ passwordless sign-in

    /**
     * Options for a passwordless sign-in with a passkey: {@code navigator.credentials.get} with an empty
     * {@code allowCredentials}, so the authenticator offers its own discoverable credentials.
     *
     * <p>Takes no body. Nothing about the caller or any account shapes the answer, which is why it cannot be used to
     * ask whether an account exists or has a passkey.
     */
    @PostMapping("/login/options")
    @PermitAnonymous(reason = "Starts a passwordless passkey sign-in, which by definition has no session yet. "
            + "Takes no input and returns only a fresh server challenge with an empty allow-list, identical for "
            + "every caller, so it reveals nothing about any account. The challenge is single-use, expires in "
            + "5 minutes and is bound to the requesting device. Rate limited per IP+device and per IP, "
            + "fail-closed.")
    public WebauthnService.AssertionOptions passkeySignInOptions(HttpServletRequest httpRequest) {
        return webauthn.beginPasskeySignIn(ClientContexts.from(httpRequest));
    }

    /**
     * Completes a passwordless sign-in.
     *
     * <p>Returns the same {@code LoginResponse} as {@code POST /auth/login}, so a client has one branch for every
     * sign-in. Today it is always {@code AUTHENTICATED} with {@code amr = ["webauthn"]}; a
     * {@code DEVICE_VERIFICATION_REQUIRED} is possible in the contract because the new-device policy is consulted,
     * though that policy currently challenges password sign-ins only.
     */
    @PostMapping("/login")
    @PermitAnonymous(reason = "A signature, with user verification, over a server-issued challenge from a "
            + "registered passkey is the credential. The challenge is single-use and spent before the signature "
            + "is checked; every refusal is the same 401 PASSKEY_NOT_ACCEPTED so credential ids cannot be "
            + "probed. Rate limited per IP+device and per IP, fail-closed.")
    public AuthResponses.LoginResponse passkeySignIn(
            @Valid @RequestBody ResponseOnlyRequest request,
            HttpServletRequest httpRequest) {
        return AuthResponses.LoginResponse.of(
                webauthn.completePasskeySignIn(request.response(), ClientContexts.from(httpRequest)));
    }

    // ------------------------------------------------------------------ step-up

    /** Options for a step-up assertion by the signed-in account. */
    @PostMapping("/step-up/options")
    @RequiresPermission(Permission.AUTH_STEPUP_PERFORM)
    @PermitStaffFactorEnrolment(because = "Begins the assertion that puts `webauthn` into the session's "
            + "amr. This is the route a role requiring a hardware factor uses to satisfy that "
            + "requirement, so refusing it for want of the requirement is circular.")
    public WebauthnService.AssertionOptions stepUpOptions() {
        return webauthn.beginStepUpAssertion(CurrentPrincipal.require());
    }

    /**
     * Completes a step-up assertion.
     *
     * <p>Adds {@code webauthn} to the session's {@code amr}. This is the route by which an account
     * holding a WebAuthn-gated role — {@code TRUST_SAFETY_ADMIN}, {@code ADMIN}, {@code SUPER_ADMIN} —
     * turns a password-and-TOTP session into one those roles can actually use, without signing out.
     */
    @PostMapping("/step-up")
    @RequiresPermission(Permission.AUTH_STEPUP_PERFORM)
    @PermitStaffFactorEnrolment(because = "Completes the assertion that satisfies the hardware-factor "
            + "requirement. The one route that can turn the check from failing to passing, so it cannot "
            + "itself be gated on the check.")
    public AuthResponses.StepUpResponse stepUp(@Valid @RequestBody ResponseOnlyRequest request) {
        return new AuthResponses.StepUpResponse(
                webauthn.completeStepUpAssertion(CurrentPrincipal.require(), request.response()),
                java.time.Duration.ofMinutes(15).toSeconds());
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param response the browser's {@code PublicKeyCredential.toJSON()} output, passed through whole.
     *                 Not destructured into {@code attestationObject} / {@code clientDataJSON} fields
     *                 deliberately: the library parses the canonical form, and re-assembling it here
     *                 would be a second parser to keep in step with the first
     * @param label    the user's name for the key. Optional — a passkey with no nickname is still a
     *                 passkey, and forcing a name at enrolment is a step people abandon
     */
    public record RegistrationRequest(
            @NotBlank @Size(max = 20_000) String response,
            @Size(max = 120) String label
    ) {
        /** Never prints the response body: it is long, and it is credential material. */
        @Override
        public String toString() {
            return "RegistrationRequest[label=%s, responseBytes=%d]"
                    .formatted(label, response == null ? 0 : response.length());
        }
    }

    public record TicketRequest(@NotBlank @Size(max = 128) String mfaTicket) {
        @Override
        public String toString() {
            return "TicketRequest[ticket withheld]";
        }
    }

    public record AssertionRequest(
            @NotBlank @Size(max = 128) String mfaTicket,
            @NotBlank @Size(max = 20_000) String response
    ) {
        @Override
        public String toString() {
            return "AssertionRequest[ticket and response withheld]";
        }
    }

    public record ResponseOnlyRequest(@NotBlank @Size(max = 20_000) String response) {
        @Override
        public String toString() {
            return "ResponseOnlyRequest[response withheld]";
        }
    }
}
