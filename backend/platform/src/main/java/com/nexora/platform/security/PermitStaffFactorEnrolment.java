package com.nexora.platform.security;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * Keeps a route reachable for a staff account that cannot yet satisfy its factor requirement.
 *
 * <h2>The deadlock this exists to break</h2>
 * {@link AuthorizationInterceptor} refuses every authenticated request from a staff principal whose
 * {@code amr} lacks a second factor, and refuses {@code TRUST_SAFETY_ADMIN}, {@code ADMIN} and
 * {@code SUPER_ADMIN} whose {@code amr} lacks {@code webauthn} specifically
 * ({@link Role#requiresWebauthn()}). That check runs before permissions and applies to <em>every</em>
 * route — including the routes by which a factor is obtained.
 *
 * <p>The consequence was a total deadlock, and it is worth spelling out because it reads as a working
 * policy right up until somebody tries to use it:
 *
 * <ul>
 *   <li>A staff account signing in with a password alone has {@code amr = {pwd}}. It is refused on
 *       {@code POST /auth/mfa/totp}, so it cannot enrol the TOTP factor that would let it in.</li>
 *   <li>A {@code ADMIN} signing in with a password and a TOTP code has {@code amr = {pwd, otp}}. It
 *       passes the first half and fails the WebAuthn half — so it is refused on
 *       {@code POST /auth/webauthn/registration/options} and on
 *       {@code POST /auth/webauthn/step-up/options}, which are the only two routes that could ever put
 *       {@code webauthn} into its {@code amr}.</li>
 * </ul>
 *
 * <p>So there was no sequence of requests by which those three roles became usable. Not a weak control
 * — an unsatisfiable one, which is worse, because a control that always denies looks indistinguishable
 * from a control that is working.
 *
 * <h2>What this waives, and what it emphatically does not</h2>
 * This waives one gate: "your session has not proved a strong enough factor". Everything else runs
 * unchanged — the account must still be authenticated with a live session, the account-state check has
 * already passed, and the route's own {@link RequiresPermission} and {@link RequiresGuard} declarations
 * are still enforced.
 *
 * <p>It must therefore only ever be placed on a route that does one of three things: report the
 * caller's own factor status, add a factor to the caller's own account, or assert one. A route carrying
 * this annotation must grant <b>no</b> staff capability and must read <b>no</b> other account's data. A
 * moderation queue with this annotation on it would be a straightforward privilege escalation.
 *
 * <h2>The residual risk, stated plainly</h2>
 * An attacker holding a stolen password for a staff account that has <em>no</em> second factor can use
 * the carve-out to enrol their own authenticator and thereby gain staff access. That risk is real and it
 * is not created here: {@code POST /auth/mfa/totp} has always required only a session. What is new is
 * that it now also applies to staff accounts, where previously the same request was refused — and the
 * refusal did not protect anything, because it also locked the legitimate owner out permanently, leaving
 * the account dead rather than safe.
 *
 * <p>Two things keep it bounded, and both belong in the runbook rather than in code:
 * <ul>
 *   <li>A staff role should be granted <em>after</em> the person has enrolled a factor, so the window in
 *       which this carve-out is load-bearing does not exist in normal operation.</li>
 *   <li>Every use of the carve-out by a staff principal is logged at {@code WARN} with the route, so a
 *       first-factor enrolment on a privileged account is visible rather than silent.</li>
 * </ul>
 *
 * <h2>{@link #because()} is required</h2>
 * Same reasoning as {@link PermitRestrictedState}: this is a deliberate hole in a blanket rule, and why
 * it is safe is never obvious from the route name. Requiring the sentence means the next reader can
 * judge whether it is still true instead of leaving it alone because they cannot tell.
 *
 * <pre>{@code
 * @PostMapping("/webauthn/registration/options")
 * @RequiresPermission(Permission.AUTH_MFA_ENROLL_OWN)
 * @PermitStaffFactorEnrolment(because = "This is how a passkey is enrolled, so gating it on already "
 *         + "having one is the deadlock described in the annotation.")
 * RegistrationOptions registrationOptions() { … }
 * }</pre>
 */
@Target({ElementType.METHOD, ElementType.TYPE})
@Retention(RetentionPolicy.RUNTIME)
@Documented
public @interface PermitStaffFactorEnrolment {

    /** Why this route must stay reachable without a satisfied factor. Read by humans. */
    String because();
}
