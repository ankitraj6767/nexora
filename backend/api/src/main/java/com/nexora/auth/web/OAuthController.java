package com.nexora.auth.web;

import com.nexora.auth.domain.LoginOutcome;
import com.nexora.auth.domain.OAuthProvider;
import com.nexora.auth.domain.OAuthService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Past;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.time.LocalDate;

/**
 * Google and Apple: sign in, sign up, connect and disconnect.
 *
 * <h2>Two shapes of the same flow</h2>
 * The web app runs the authorization-code flow: {@code /authorize} returns the provider URL (with a nonce we
 * recorded), the browser comes back with a code, and {@code /code} exchanges it — the client secret never leaves
 * the API. The apps run the platform SDKs: {@code /nonce}, then {@code /token} with the ID token the SDK returned.
 * Both end in the same verification and the same account decision.
 *
 * <p>Every provider endpoint answers {@code 501} for a provider that is not configured, and {@code GET
 * /api/v1/meta/config} says which are, so a client never shows a button for one.
 */
@RestController
@RequestMapping("/api/v1/auth/oauth")
public class OAuthController {

    private final OAuthService oauth;

    public OAuthController(OAuthService oauth) {
        this.oauth = oauth;
    }

    // ------------------------------------------------------------------ sign in

    @PostMapping("/{provider}/authorize")
    @PermitAnonymous(reason = "Starts a provider round trip before any session exists. Issues a single-use "
            + "nonce and returns a URL; the redirect target is restricted to configured origins.")
    public AuthorizationResponse authorize(@PathVariable String provider,
                                           @Valid @RequestBody AuthorizeRequest request) {
        return AuthorizationResponse.of(oauth.authorize(OAuthProvider.fromPath(provider), request.redirectUri(),
                request.state(), request.codeChallenge()));
    }

    @PostMapping("/{provider}/code")
    @PermitAnonymous(reason = "The provider's authorization code is the credential. Exchanged server-side with "
            + "the client secret, and the ID token must carry an unspent nonce we issued. Metered per IP.")
    public OAuthSignInResponse signInWithCode(@PathVariable String provider,
                                              @Valid @RequestBody CodeRequest request,
                                              HttpServletRequest http) {
        return OAuthSignInResponse.of(oauth.signInWithCode(OAuthProvider.fromPath(provider), request.code(),
                request.codeVerifier(), request.redirectUri(), request.nonce(), request.name(),
                ClientContexts.from(http)));
    }

    @PostMapping("/{provider}/nonce")
    @PermitAnonymous(reason = "The apps need a nonce before the platform SDK runs. A nonce grants nothing on "
            + "its own and expires in ten minutes.")
    public AuthorizationResponse nonce(@PathVariable String provider) {
        return AuthorizationResponse.of(oauth.issueNonce(OAuthProvider.fromPath(provider)));
    }

    @PostMapping("/{provider}/token")
    @PermitAnonymous(reason = "The provider-signed ID token is the credential: signature, issuer, audience, "
            + "expiry and an unspent nonce are all checked. Metered per IP.")
    public OAuthSignInResponse signInWithIdToken(@PathVariable String provider,
                                                 @Valid @RequestBody IdTokenRequest request,
                                                 HttpServletRequest http) {
        return OAuthSignInResponse.of(oauth.signInWithIdToken(OAuthProvider.fromPath(provider), request.idToken(),
                request.nonce(), request.name(), ClientContexts.from(http)));
    }

    @PostMapping("/signup")
    @PermitAnonymous(reason = "Completes a signup begun by a verified provider identity. The single-use ticket "
            + "is the credential; signup rate limits apply, fail-closed, and the age gate runs in identity.")
    public AuthResponses.LoginResponse signup(@Valid @RequestBody SignupRequest request, HttpServletRequest http) {
        LoginOutcome outcome = oauth.completeSignup(request.ticket(), new OAuthService.SignupCommand(
                request.handle(), request.displayName(), request.birthDate(), request.countryCode(),
                request.locale() == null || request.locale().isBlank() ? "en-IN" : request.locale(),
                request.timezone() == null || request.timezone().isBlank() ? "Asia/Kolkata" : request.timezone(),
                request.inviteToken()),
                ClientContexts.from(http));
        return login(outcome);
    }

    // ------------------------------------------------------------------ connected accounts

    @GetMapping
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public OAuthService.Status status() {
        return oauth.status(CurrentPrincipal.require());
    }

    @PostMapping("/{provider}/link/authorize")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, audited = true)
    public AuthorizationResponse authorizeLink(@PathVariable String provider,
                                               @Valid @RequestBody LinkAuthorizeRequest request) {
        return AuthorizationResponse.of(oauth.authorizeLink(CurrentPrincipal.require(),
                OAuthProvider.fromPath(provider), request.redirectUri(), request.state(), request.codeChallenge(),
                request.currentPassword()));
    }

    @PostMapping("/{provider}/link/nonce")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, audited = true)
    public AuthorizationResponse linkNonce(@PathVariable String provider,
                                           @Valid @RequestBody(required = false) PasswordRequest request) {
        return AuthorizationResponse.of(oauth.issueLinkNonce(CurrentPrincipal.require(),
                OAuthProvider.fromPath(provider), request == null ? null : request.currentPassword()));
    }

    @PostMapping("/{provider}/link")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, audited = true)
    public OAuthService.Connected link(@PathVariable String provider, @Valid @RequestBody LinkRequest request) {
        return oauth.link(CurrentPrincipal.require(), OAuthProvider.fromPath(provider), request.code(),
                request.codeVerifier(), request.redirectUri(), request.idToken(), request.nonce());
    }

    @PostMapping("/{provider}/unlink")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unlink(@PathVariable String provider, @Valid @RequestBody(required = false) UnlinkRequest request) {
        oauth.unlink(CurrentPrincipal.require(), OAuthProvider.fromPath(provider),
                request == null ? null : request.currentPassword(),
                request == null ? null : request.expectedLinkedAt());
    }

    // ------------------------------------------------------------------ payloads

    private static AuthResponses.LoginResponse login(LoginOutcome outcome) {
        return AuthResponses.LoginResponse.of(outcome);
    }

    /**
     * @param state         opaque, generated and checked by the web app against its own cookie; passed through
     * @param codeChallenge the S256 PKCE challenge; the verifier stays with the web app until {@code /code}
     */
    public record AuthorizeRequest(
            @NotBlank @Size(max = 300) String redirectUri,
            @NotBlank @Size(min = 16, max = 128) String state,
            @NotBlank @Size(min = 43, max = 128) String codeChallenge
    ) {
    }

    public record LinkAuthorizeRequest(
            @NotBlank @Size(max = 300) String redirectUri,
            @NotBlank @Size(min = 16, max = 128) String state,
            @NotBlank @Size(min = 43, max = 128) String codeChallenge,
            @Size(max = 256) String currentPassword
    ) {
        @Override
        public String toString() {
            return "LinkAuthorizeRequest[withheld]";
        }
    }

    public record CodeRequest(
            @NotBlank @Size(max = 2048) String code,
            @Size(max = 128) String codeVerifier,
            @NotBlank @Size(max = 300) String redirectUri,
            @NotBlank @Size(max = 128) String nonce,
            @Size(max = 100) String name
    ) {
        @Override
        public String toString() {
            return "CodeRequest[withheld]";
        }
    }

    /** @param name Apple sends the name to the app once, on first sign-in, and never in the token */
    public record IdTokenRequest(
            @NotBlank @Size(max = 8192) String idToken,
            @NotBlank @Size(max = 128) String nonce,
            @Size(max = 100) String name
    ) {
        @Override
        public String toString() {
            return "IdTokenRequest[withheld]";
        }
    }

    public record LinkRequest(
            @Size(max = 2048) String code,
            @Size(max = 128) String codeVerifier,
            @Size(max = 300) String redirectUri,
            @Size(max = 8192) String idToken,
            @NotBlank @Size(max = 128) String nonce
    ) {
        @Override
        public String toString() {
            return "LinkRequest[withheld]";
        }
    }

    public record PasswordRequest(@Size(max = 256) String currentPassword) {
        @Override
        public String toString() {
            return "PasswordRequest[withheld]";
        }
    }

    public record UnlinkRequest(@Size(max = 256) String currentPassword, Instant expectedLinkedAt) {
        @Override
        public String toString() {
            return "UnlinkRequest[withheld]";
        }
    }

    public record SignupRequest(
            @NotBlank @Size(max = 128) String ticket,
            @NotBlank
            @Size(min = 3, max = 24)
            @Pattern(regexp = "^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$",
                    message = "Use 3-24 lower-case letters, numbers, dots or underscores.")
            String handle,
            @NotBlank @Size(max = 50) String displayName,
            @NotNull @Past LocalDate birthDate,
            @Pattern(regexp = "^[A-Za-z]{2}$", message = "Use a two-letter country code.") String countryCode,
            @Size(max = 10) String locale,
            @Size(max = 64) String timezone,
            /**
             * The token from an invite link, optional and additive. Ignored rather than refused when unknown, revoked,
             * expired or used up. The provider verified the email, so the invite completes (and the inviter is
             * followed) as the account is created.
             */
            @Size(max = 64) @Pattern(regexp = "^[A-Za-z0-9_-]*$", message = "That invite link isn't valid.")
            String inviteToken
    ) {
        /** Never prints the ticket or the invite token. */
        @Override
        public String toString() {
            return "SignupRequest[handle=%s]".formatted(handle);
        }
    }

    public record AuthorizationResponse(String authorizationUrl, String nonce, Instant expiresAt) {
        static AuthorizationResponse of(OAuthService.Authorization authorization) {
            return new AuthorizationResponse(authorization.authorizationUrl(), authorization.nonce(),
                    authorization.expiresAt());
        }

        @Override
        public String toString() {
            return "AuthorizationResponse[expiresAt=%s]".formatted(expiresAt);
        }
    }

    public record SignupResponse(String ticket, String email, String suggestedName, Instant expiresAt) {
        @Override
        public String toString() {
            return "SignupResponse[expiresAt=%s]".formatted(expiresAt);
        }
    }

    /**
     * {@code AUTHENTICATED} and {@code MFA_REQUIRED} as for a password sign-in, plus {@code SIGNUP_REQUIRED} for a
     * provider identity that is new here.
     */
    public record OAuthSignInResponse(String status, AuthResponses.TokenResponse tokens,
                                      AuthResponses.MfaChallengeResponse mfa, SignupResponse signup,
                                      boolean newDevice, boolean reactivated) {

        static OAuthSignInResponse of(OAuthService.Outcome outcome) {
            return switch (outcome) {
                case OAuthService.Outcome.SignupRequired signup -> new OAuthSignInResponse("SIGNUP_REQUIRED", null,
                        null, new SignupResponse(signup.ticket(), signup.email(), signup.suggestedName(),
                        signup.expiresAt()), false, false);
                case OAuthService.Outcome.SignedIn signedIn -> {
                    AuthResponses.LoginResponse login = login(signedIn.login());
                    yield new OAuthSignInResponse(login.status(), login.tokens(), login.mfa(), null,
                            login.newDevice(), login.reactivated());
                }
            };
        }
    }
}
