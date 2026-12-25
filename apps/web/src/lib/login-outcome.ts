// Server-only (imports next/headers through session helpers). Deliberately not 'use server'.
import { brand } from '@nexora/design-tokens';
import { setDeviceChallenge } from './device-challenge';
import { setMfaChallenge } from './mfa-challenge';
import { setSession, toSessionTokens } from './session';
import { returningOnboardingDestination } from './onboarding-session';
import type { LoginResponse } from './types';

/** Where to go next after a first factor succeeded, or why the result could not be applied. */
export type AppliedLogin = { next: string } | { error: string; code: string };

/**
 * Applies what the API said after a first factor: store the MFA ticket and go to `/login/mfa`, or store the
 * session and go to the feed. Shared by the password, text-message and Google/Apple sign-ins so the checks
 * below cannot drift between them.
 */
export async function applyLoginOutcome(outcome: LoginResponse): Promise<AppliedLogin> {
  if (outcome.status === 'MFA_REQUIRED') {
    const ticket = outcome.mfa?.mfaTicket;
    if (!ticket) {
      // The server said a factor is required and did not say how to provide one. Surfaced rather than
      // guessed at, because the only guess available is "sign them in anyway".
      return {
        error: 'The second-factor step could not be started. Try signing in again.',
        code: 'MFA_TICKET_MISSING',
      };
    }
    const saved = await setMfaChallenge({
      ticket,
      methods: [...(outcome.mfa?.methods ?? [])],
      expiresAt: outcome.mfa?.expiresAt,
    });
    if (!saved) {
      return {
        error: 'Signed in, but the next step could not be saved. Check that cookies are enabled.',
        code: 'SESSION_NOT_PERSISTED',
      };
    }
    return { next: '/login/mfa' };
  }
  if (outcome.status === 'DEVICE_VERIFICATION_REQUIRED') {
    const device = outcome.deviceVerification;
    if (!device?.deviceTicket) {
      return {
        error: 'This device could not be verified. Try signing in again.',
        code: 'DEVICE_TICKET_MISSING',
      };
    }
    const saved = await setDeviceChallenge({
      ticket: device.deviceTicket,
      ...(device.channel ? { channel: device.channel } : {}),
      ...(device.destinationHint ? { destinationHint: device.destinationHint } : {}),
      ...(device.expiresAt ? { expiresAt: device.expiresAt } : {}),
    });
    if (!saved) {
      return {
        error: 'Signed in, but the next step could not be saved. Check that cookies are enabled.',
        code: 'SESSION_NOT_PERSISTED',
      };
    }
    return { next: '/login/device' };
  }

  // Tokens are nested under `tokens` and only present when the status is AUTHENTICATED. Checking
  // explicitly rather than trusting the type: this response is exactly where a hand-written type
  // drifted from the server before, and the failure was silent.
  if (outcome.status !== 'AUTHENTICATED' || !outcome.tokens) {
    return {
      error: `${brand.name} returned a sign-in result this app does not understand.`,
      code: 'UNEXPECTED_LOGIN_STATUS',
    };
  }

  // Narrowed explicitly. The generated envelope has every field optional, so this is the step that
  // proves a real token arrived.
  const tokens = toSessionTokens(outcome.tokens);
  if (!tokens) {
    return {
      error: `${brand.name} signed you in but did not return a session. Try again.`,
      code: 'TOKENS_MISSING',
    };
  }

  // A failed cookie write is reported, not ignored. Falling through would send the user to /feed with no
  // session, which bounces straight back to /login and reads exactly like "my sign-in was rejected".
  if (!(await setSession(tokens))) {
    return {
      error: 'Signed in, but the session could not be saved. Check that cookies are enabled.',
      code: 'SESSION_NOT_PERSISTED',
    };
  }
  return { next: await returningOnboardingDestination() };
}
