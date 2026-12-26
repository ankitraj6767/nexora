// Server-only (imports next/headers through session helpers). Deliberately not 'use server'.
import { brand } from '@nexora/design-tokens';
import { setDeviceChallenge } from './device-challenge';
import { setMfaChallenge } from './mfa-challenge';
import { setSession, toSessionTokens } from './session';
import { returningOnboardingDestination } from './onboarding-session';
import { confirmedLoginReceipt } from './login-receipts';

/** Where to go next after a first factor succeeded, or why the result could not be applied. */
export type AppliedLogin = { next: string } | { error: string; code: string };

async function saved(write: () => Promise<boolean>): Promise<boolean> {
  try {
    return await write();
  } catch {
    return false;
  }
}
const unconfirmed = {
  error: `${brand.name} returned a sign-in result this app does not understand.`,
  code: 'UNEXPECTED_LOGIN_STATUS',
};
const pendingNotSaved = {
  error:
    'The first step succeeded, but the next step could not be saved. Check that cookies are enabled.',
  code: 'SESSION_NOT_PERSISTED',
};

/**
 * Apply only one complete native outcome. Real first-factor, second-factor and authenticated
 * receipts are mutually exclusive: an absent or malformed field must never mount a factor
 * screen or create the appearance of an authenticated session. Shared by password, phone,
 * OAuth and passkey sign-in. The server remains the authority for which factor is required.
 */
export async function applyLoginOutcome(outcome: unknown): Promise<AppliedLogin> {
  const receipt = confirmedLoginReceipt(outcome);
  if (!receipt) return unconfirmed;
  if (receipt.status === 'MFA_REQUIRED') {
    if (!(await saved(() => setMfaChallenge(receipt.mfa)))) return pendingNotSaved;
    return { next: '/login/mfa' };
  }
  if (receipt.status === 'DEVICE_VERIFICATION_REQUIRED') {
    if (!(await saved(() => setDeviceChallenge(receipt.device)))) return pendingNotSaved;
    return { next: '/login/device' };
  }
  const tokens = toSessionTokens(receipt.tokens);
  if (!tokens) return unconfirmed;
  if (!(await saved(() => setSession(tokens)))) {
    return {
      error: 'Signed in, but the session could not be saved. Check that cookies are enabled.',
      code: 'SESSION_NOT_PERSISTED',
    };
  }
  return { next: await returningOnboardingDestination() };
}
